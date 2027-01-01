import type { PlanAlert } from '../state/planLimits'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react'
import type { ContextWindow } from '../state/context'
import { Icon } from './icons'
import { $contributions } from '../plugins/contributions'
import { hasComposerMiddleware, runComposerMiddleware, stillTheDraftAsked } from '../plugins/composerPieces'
import { insertedDraft, joinComposerBus, noteComposerFocus, type ComposerSurface } from '../plugins/composerBus'
import { PluginAttachButtons, PluginComposerSlot } from './PluginSlots'
import { reasoningLabel } from '../state/models'
import { APPROVAL_ICONS, approvalModeTitle, type ApprovalMode } from '../state/approvalMode'
import { Orb } from './Orb'
import { t } from '@shared/i18n'
import { LONG_PASTE_CHARACTERS, attachmentLimitBytes, displayName, joinedWithPaste, pastePreview, restagePaste, stagePaste, tooLargeMessage, voiceTooLargeMessage, type StagedAttachment } from '../state/attachments'
import { stageFile } from '../state/picture'
import { useRecorder } from '../state/useRecorder'
import type { BusyMode } from '../state/busyMode'
import { blobToBase64, durationLabel, heardWords, streamedWords, transcribe, voiceFileName, voicePromptText, type SendExtras } from '../state/voice'
import { looksLikeSlashCommand, sendDidNotGo, suggestCommands, type SlashCommand } from '../state/slash'
import { INSTRUCTIONS_EVENT, TAP_GUARD_MS, askable, instructionsKey, pauseDelay, suggestionKey, type DraftGuesses, type SuggestionItem } from '../state/predictive'
import { composerDrafts, draftStoreKey, joinDrafts, sameDraftTab, type ComposerDraft } from '../state/composerDrafts'
import { SummaryHost } from '../state/useStepSummaries'
import { ClipInbox, indexedClipStore, keepsAfter, memoryClipStore, withRetries, type DictationClip } from '../state/dictationClips'
import { forgetDictated, learnCorrection, noteDictated, takeCorrections, type DictationCorrection } from '../state/dictationVocabulary'
import { botMentionChoices, filterMentionChoices, insertingMention, mentionQueryAt, mentionTag, type MentionChoice } from '../state/botMentions'
import type { Bot } from '../state/bots'
import { addingQuote, carriesReply, quoteIndex, excerpt, insertQuote, quotedMessage, type QuoteRequest, type ReplyReference } from '../state/quote'
import type { QuoteDesk } from '../state/quoteDesk'
import { ask } from '../state/dialogs'
import { FileViewer } from './FileViewer'
import { PastedTextEditor } from './PastedTextEditor'
import { gatewaySource, usePicture } from './Picture'
import { appendWorkspacePaths, droppedWorkspaceReference, isWorkspaceDrag, type WorkspaceReference } from '../state/workspaceReferences'
import { replySpeedLabel, replySpeedSpoken } from '../state/replySpeeds'
import type { ComposerReplySpeed } from '../state/useReplySpeeds'
import { ScreenshotButton } from './ScreenshotButton'
import { Spinner } from './Spinner'
import { glyphs, sendKeys, stopKeys, voiceSendKey } from '../state/shortcuts'
import { RECORD_EVENT, sendsVoice } from '../state/recordKey'
import { enterSendsNow, useEnterSends } from '../state/returnKey'
import { carryHistory, forgetSent, noteSent, recallStep } from '../state/composerHistory'
import { COMPOSER_FOLDS, foldComposerRow } from '../state/composerFold'

const onMac = () => window.conduit.platform === 'darwin'
import { promptCacheChipLabel, promptCacheChipTitle } from '../state/promptCache'
import { usePromptCacheInComposer, usePromptCacheState } from '../state/usePromptCache'

/**
 * Whether a composer element is on screen: connected, outside any hidden or
 * inert pane (a kept chat, a Code workspace over the same Workbench), and
 * visibly laid out (a chat covered by a docked one is display:none).
 */
export function composerShown(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && !el.closest('[hidden], [inert]') && (typeof el.checkVisibility !== 'function' || el.checkVisibility())
}

/** The last folder of a path, the way the phone's chip shows it. */
function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

const busyModeName = (mode: BusyMode) => (mode === 'steer' ? t('Steer') : mode === 'queue' ? t('Queue') : t('Interrupt'))

/** Whether a drag carries files (not words or a link). */
function carriesFiles(event: DragEvent | globalThis.DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function ReferenceThumbnail({ reference }: { reference: WorkspaceReference }) {
  const src = usePicture(gatewaySource(reference.path, reference.name, reference.profile))
  const [failed, setFailed] = useState<string | null>(null)
  return src && src !== failed ? <img src={src} alt="" onError={() => setFailed(src)} /> : <Icon name="image" />
}

interface Props {
  placeholder: string
  running: boolean
  disabled: boolean
  model?: string
  cwd?: string
  /**
   * A new chat's Project chip (desktop#605), in the folder chip's place until
   * the chat is made: `label` names its project, `onPick` opens the menu at the chip.
   */
  project?: { label: string; open: boolean; onPick: (chip: DOMRect) => void }
  /** The chat's own sends take a busy mode for one message (Steer, Queue, Interrupt): holding Send, right-click, or ArrowUp on it offers them while a turn runs. Rooms and Quick ask leave it off. */
  chooseBusyMode?: boolean
  /** This Hermes lets a message with files stop the reply (the Webapp's session authority), so those choices stay with files: Queue and Interrupt. */
  filesInterrupt?: boolean
  /** What a plain send into the running turn does (Settings > Chat > During a response), said beside Send. */
  busyMode?: BusyMode
  /** The chat has a goal Hermes is working toward: on the Webapp, a message into its turn pauses it, and a queued one doesn't. */
  goalActive?: boolean
  /** Sends the message. A promise of false means it didn't go: its words, files and reply come back to the draft. */
  onSend: (text: string, attachments: StagedAttachment[], extras?: SendExtras) => void | Promise<boolean | string | void>
  onStop: () => void
  focusKey: string
  /** Which chat's draft this is: words, files and a reply wait here for that chat until sent. Defaults to `focusKey`. */
  draftKey?: string
  /**
   * The chat draft key a send from a New Chat just made. Once Hermes gives a new chat its id, its words, files, reply and
   * sends still out belong to the chat, not the tab's New Chat draft (desktop#1130). A new object each time: it is taken once.
   */
  draftClaim?: { key: string } | null
  /** Pictures and files can go with the message: the Attach button, a pasted picture, a long paste, a drop. */
  canAttach?: boolean
  /** Whether this chat's workspace explorer can stage host paths here. */
  canReferenceWorkspace?: boolean
  /** Where else a dropped file attaches (the chat around the composer). */
  dropZone?: RefObject<HTMLElement | null>
  /** Told whether anything shows above the field (files, a reply, suggestions), so a small window can make room. */
  onStagedChange?: (staged: boolean) => void
  /** Why the staged files can't go with this message, checked on Send, or null. */
  checkAttachments?: (attachments: StagedAttachment[]) => string | null
  /** The page on screen in the shared browser beside the chat, which goes with the message until it's left out. */
  browserPage?: { site: string; title: string; working?: boolean; onLeaveOut: () => void; marks?: { n: number; label: string }[]; onUnmark?: (n: number) => void }
  /** A quote from the transcript: words go in the draft, a message or passage becomes a numbered quote chip. */
  quote?: QuoteRequest | null
  /** The chat's quote desk: the transcript marks the quotes waiting here, and a mark's click opens its comment (issue 1672). */
  quoteDesk?: QuoteDesk
  /** Files to stage now (Quick ask's screenshot), once per id. */
  stageFiles?: { id: number; files: File[] } | null
  /** Ask Hermes About Screen beside Attach: takes the screen and stages it (Quick ask); `capturing` while it runs. */
  screenshot?: { take: () => void; capturing: boolean }
  /** Bumped to send what's in the draft now (a tapped takeover made the chat Conduit's). */
  sendNow?: number
  /** The chat compresses now: "Compressing…" above the field, as on the phone, until Hermes is done. */
  compressing?: boolean
  /** Suggested replies, best first: shown while the draft is empty and nothing is staged. */
  replies?: string[]
  /** A suggested reply clicked: sent as the next message. */
  onSuggestion?: (text: string) => void
  /** Asks about the draft once typing pauses (Predictive's While I pause). */
  onDraftPause?: (draft: string) => Promise<DraftGuesses | null>
  /** Told whether the draft has words or anything staged, so Hermes doesn't follow up while you write and a card can't send. */
  onDrafting?: (drafting: boolean) => void
  /** The model chip's click: the Model panel. Without it the chip only shows the model. */
  onModel?: () => void
  /** The chat's reasoning effort, shown on the model chip after the model (Hermes' word; empty is the model's own default). */
  reasoning?: string
  /**
   * The approval mode the chat runs under (approvalMark): its mark before the model name, Off with a warm
   * outline (issue 1061, Eric's pick F; a mark per mode, hermes-conduit#3831). `held` while the profile's Off holds it.
   */
  approval?: { mode: ApprovalMode; held: boolean }
  /** How full the chat's context window is; the ring (shown from the start, at 0% until Hermes says, as the phone's) opens the Context panel. */
  context?: ContextWindow
  /** The chat's provider under a fifth left or limited: a dot on the ring, its line in the tooltip (planLimits.ts, hermes-conduit issue 3847). */
  planAlert?: PlanAlert | null
  onContext?: () => void
  /** The newest reply's speed while Show reply speed in the composer is on (desktop#718); informational only. */
  speed?: ComposerReplySpeed
  /** The prompt cache's deadline (epoch seconds) while Hermes knows it; shown while Show prompt cache in the composer is on. */
  promptCache?: number
  /** The slash commands this chat takes, suggested as a `/` is typed. None in a room. */
  commands?: SlashCommand[]
  /** The draft's words as they go, before any reply wraps them (a room's To row puts its picks' tags in front). */
  address?: (draft: string) => string
  /**
   * The text sent for a draft with quotes. Defaults to a chat's (quotedMessage). With it, the composer holds one quote
   * with no comment, a new quote taking its place: a room's reply threads under the one message it quotes.
   */
  wrapReply?: (reply: ReplyReference, draft: string) => string
  /** The microphone: a recording typed out (Dictate) or sent as a voice message, transcribed in this profile. */
  voice?: { profile?: string }
  /** The bots a chat can tag: the @ list as `@` is typed, and Mention a Bot beside Attach. The chat's own bot is left out. */
  mentionBots?: Bot[]
  /** A room's @ list (its members, then everyone), in place of a chat's bots; a room has no Mention a Bot. */
  mentions?: MentionChoice[]
  /** Shown while the draft starts with `/` where nothing runs slash commands (a room): it goes as written. */
  slashNote?: string
  /** The field's id, its label's target: another composer on screen beside the chat's (the Beside pane) takes its own. */
  fieldId?: string
  /**
   * The chat's ids (live session, stored id) a plugin's `host.composer` reaches this box by (plugins/composerBus.ts).
   * Only the main window's chat and the chat beside it pass them: they are where plugins draw.
   */
  pluginSessions?: readonly string[]
  /** The chat's own box, not the one beside it: `null` and `'new'` fall back to it. */
  pluginPrimary?: boolean
}

/** A quote's hover text: whose words, all of them, and the comment under them. */
const quoteTitle = (quote: ReplyReference) =>
  [t('Replying to {name}', { name: quote.author }), quote.text, quote.comment?.trim() ? `${t('Comment')}: ${quote.comment.trim()}` : ''].filter(Boolean).join('\n\n')

/** The newest of a recording's live words, as much as the strip has room for. */
export const liveTail = (words: string, room = 120) => (words.length > room ? `…${words.slice(-room).trimStart()}` : words)

/** Hermes dictations whose words haven't reached a draft, kept on this computer (the phone's DictationClipStore). */
export const dictationClips = new ClipInbox(typeof indexedDB === 'undefined' ? memoryClipStore() : indexedClipStore())
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Enter sends, Shift Enter adds a line (or Enter adds one and ⌘/Ctrl Enter sends, Settings › Enter sends); while a turn runs the send button stops it. */
export function Composer({
  placeholder,
  running,
  disabled,
  chooseBusyMode,
  filesInterrupt,
  busyMode,
  goalActive,
  model,
  cwd,
  project,
  onSend,
  onStop,
  focusKey,
  draftKey,
  draftClaim,
  canAttach,
  canReferenceWorkspace,
  dropZone,
  onStagedChange,
  checkAttachments,
  browserPage,
  compressing,
  quote,
  stageFiles,
  screenshot,
  sendNow = 0,
  replies: guessed,
  onSuggestion,
  onDraftPause,
  onDrafting,
  wrapReply,
  quoteDesk,
  address,
  commands,
  onModel,
  approval,
  reasoning,
  context,
  planAlert,
  onContext,
  promptCache,
  speed,
  voice,
  mentionBots,
  mentions,
  slashNote,
  fieldId = 'composer-input',
  pluginSessions,
  pluginPrimary = false
}: Props) {
  const [text, setText] = useState('')
  // The model chip: the approval mode's mark, the model and its effort; Off gets a warm outline (issue 1061).
  const effort = reasoningLabel(reasoning)
  const off = approval?.mode === 'off'
  const modelChipBody = (
    <>
      {approval ? <Icon name={APPROVAL_ICONS[approval.mode]} /> : null}
      <span className="model-chip-name">{model || t('Model')}</span>
      {model && effort ? (
        <>
          <span className="model-chip-dot" aria-hidden="true">
            ·
          </span>
          <span className="model-chip-effort">{effort}</span>
        </>
      ) : null}
    </>
  )
  // The full name and effort lead, since the chip's name can end in "…" in a narrow box (desktop#1156).
  const modelTitle = [
    model ? [model, effort].filter(Boolean).join(' · ') : t('Model'),
    approval ? t('Approval mode: {mode}', { mode: approvalModeTitle(approval.mode) }) : null,
    off
      ? approval?.held
        ? t('The profile’s approval mode is off, so every chat runs without asking. Change it in Approvals & safety.')
        : t('Tool actions in this chat run without asking.')
      : null
  ]
    .filter(Boolean)
    .join('\n')
  const enterSends = useEnterSends()
  const [attachments, setAttachments] = useState<StagedAttachment[]>([])
  const [references, setReferences] = useState<WorkspaceReference[]>([])
  /** The staged file its chip opened in the viewer, to check before it's sent (desktop#611); it closes once the file leaves the composer. */
  const [viewingId, setViewingId] = useState<string | null>(null)
  const viewing = viewingId ? (attachments.find(a => a.id === viewingId) ?? null) : null
  // Once its file is gone (removed, sent, or another chat's draft swapped in), the viewer stays closed, so the draft coming back doesn't reopen it.
  useEffect(() => {
    if (viewingId && !viewing) setViewingId(null)
  }, [viewingId, viewing])
  const closeViewer = useCallback(() => {
    setViewingId(null)
    area.current?.focus()
  }, [])
  const [notice, setNotice] = useState<string | null>(null)
  // The words the last sent message typed over its dictation, offered to remember; nothing is kept without a yes (issue 4858).
  const [correctionOffer, setCorrectionOffer] = useState<DictationCorrection[]>([])
  const [staging, setStaging] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [draggingReference, setDraggingReference] = useState(false)
  const [quotes, setQuotes] = useState<ReplyReference[]>([])
  /** The quote whose comment is open, by its place among the chips. */
  const [editingQuote, setEditingQuote] = useState<number | null>(null)
  /** Brief screen-reader announcement when a quote is added quietly without opening QuoteEditor. */
  const [quoteAnnouncement, setQuoteAnnouncement] = useState<{ id: number; text: string } | null>(null)
  const quoteAnnouncementSeq = useRef(0)
  const quoteAnnouncementTimer = useRef<number | null>(null)
  const manyQuotes = !wrapReply
  const quotesRef = useRef(quotes)
  quotesRef.current = quotes
  const [highlight, setHighlight] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const focusTimer = useRef<number | null>(null)
  const recorder = useRecorder()
  const [transcribing, setTranscribing] = useState(false)
  // The recording's meter moves on the page each frame, not through a draw of the composer (desktop#545).
  const meterOff = useRef<(() => void) | null>(null)
  const meter = useCallback(
    (bar: HTMLSpanElement | null) => {
      meterOff.current?.()
      meterOff.current = null
      if (!bar) return
      bar.style.transform = 'scaleX(0)'
      meterOff.current = recorder.onLevel(level => {
        bar.style.transform = `scaleX(${Math.min(1, level * 2.5)})`
      })
    },
    [recorder.onLevel]
  )

  useEffect(() => {
    area.current?.focus()
  }, [focusKey])

  // A draft belongs to the chat it was typed in (the phone's ComposerDraftStore): leaving keeps it, coming back brings it.
  const host = useContext(SummaryHost)
  const promptCacheShown = usePromptCacheInComposer()
  const storeKey = draftStoreKey(host, draftKey ?? focusKey)
  // An emptied draft starts its dictation over: what it said before isn't read against the next message.
  // A dictation's words just went into this draft: the draft as it left it is read against what's sent (issue 4858).
  const dictatedInto = useRef<string | null>(null)
  useEffect(() => {
    if (!text.trim()) forgetDictated(storeKey)
    else if (dictatedInto.current === storeKey) {
      dictatedInto.current = null
      noteDictated(storeKey, text)
    }
  }, [text, storeKey])
  useEffect(() => {
    if (!correctionOffer.length) return
    const gone = window.setTimeout(() => setCorrectionOffer([]), 20_000)
    return () => window.clearTimeout(gone)
  }, [correctionOffer])
  const shownDraft = useRef<ComposerDraft>({ text: '', attachments: [], quotes: [] })
  shownDraft.current = { text, attachments, references, quotes }
  const shownKey = useRef(storeKey)
  shownKey.current = storeKey
  // The draft's key before this one, so a chat Hermes names takes the New Chat's words over (desktop#1130).
  const previousKey = useRef<string | null>(null)
  /** Sends still out, by the draft each went to: the chat's own key takes them along when it gets its id. */
  const outSends = useRef(new Set<{ key: string }>())
  // The claim already taken, by its key: a later return to this chat never carries another chat's draft into it.
  const takenClaim = useRef<string | null>(null)
  // Where a draft went when its key changed (a New Chat's send made the chat, or a roster read named its bot), so what
  // answers later for the old key finds it.
  const movedKeys = useRef(new Map<string, string>())
  const followKey = (key: string) => {
    let at = key
    for (let hops = 0; movedKeys.current.has(at) && hops < 8; hops++) at = movedKeys.current.get(at)!
    return at
  }
  // The chats whose send is waiting on the plugins: one such send per chat, and another chat shown in this composer
  // can still send.
  // Each holds the key of its draft, moved with the draft, so the lock goes with the send that took it.
  const pluginsReading = useRef(new Set<{ key: string }>())
  useEffect(() => {
    recorder.cancel()
    // A key shown again is a draft of its own again (a tab's next New Chat), not the chat it once became.
    movedKeys.current.delete(storeKey)
    // A send from a New Chat made the chat: what waits here, and the sends still out, belong to the chat now, and the
    // tab's New Chat draft stays empty for the next one (desktop#1130).
    const from = previousKey.current
    previousKey.current = storeKey
    const to = draftClaim ? draftStoreKey(host, draftClaim.key) : null
    const taking = !!draftClaim && draftClaim.key !== takenClaim.current && to === storeKey && from !== null && from !== storeKey
    // The same draft under another profile: a roster read names the bot for a New Chat sent from while still bot-less, so
    // the words typed before it landed and the sends still out belong to that draft, not to a key no composer shows
    // (desktop#1130's review).
    const renamed = !taking && from !== null && sameDraftTab(from, storeKey)
    let carried: ComposerDraft | null = null
    if (from !== null && (taking || renamed)) {
      carried = composerDrafts.carry(from, storeKey)
      carryHistory(from, storeKey)
      for (const out of outSends.current) if (out.key === from) out.key = storeKey
      // A send waiting on the plugins, or an attach entry still answering, follows the draft too.
      movedKeys.current.set(from, storeKey)
      for (const reading of pluginsReading.current) if (reading.key === from) reading.key = storeKey
    }
    if (taking) takenClaim.current = draftClaim.key
    const kept = carried ?? composerDrafts.peek(storeKey)
    setText(kept?.text ?? '')
    setAttachments(kept?.attachments ?? [])
    setReferences(kept?.references ?? [])
    setNotice(null)
    if (quoteAnnouncementTimer.current) {
      clearTimeout(quoteAnnouncementTimer.current)
      quoteAnnouncementTimer.current = null
    }
    setQuoteAnnouncement(null)
    // An offer to remember a correction belongs to the chat it was sent in.
    setCorrectionOffer([])
    setQuotes(kept?.quotes ?? [])
    setEditingQuote(null)
    // Words coming back to this chat land here while it's on screen, from whichever composer they left (desktop#1112).
    const unshow = composerDrafts.show(storeKey, {
      putBack: returning => {
        const draft = joinDrafts(shownDraft.current, returning)
        shownDraft.current = draft
        setText(draft.text)
        setAttachments(draft.attachments)
        setReferences(draft.references ?? [])
        setQuotes(draft.quotes)
      },
      typeIn: words => {
        // Kept now too, so a chat change before the next render saves the words rather than the field before them.
        const kept = shownDraft.current
        shownDraft.current = { ...kept, text: kept.text ? `${kept.text} ${words}` : words }
        typeInRef.current(words)
      },
      replace: draft => {
        // Another window's edit or the host's newer words/clear: keep the field in step so closing can't put the old draft back.
        shownDraft.current = draft
        setText(draft.text)
        setAttachments(draft.attachments)
        setReferences(draft.references ?? [])
        setQuotes(draft.quotes)
        setEditingQuote(null)
      }
    })
    return () => {
      unshow()
      // A staged file that finishes after the chat changed must not take the new chat's focus.
      if (focusTimer.current) clearTimeout(focusTimer.current)
      composerDrafts.save(storeKey, shownDraft.current)
    }
  }, [storeKey])
  // The draft on screen is kept as it changes, not only once the chat changes, so a quit keeps it too (issue 4311).
  // After the effect above and keyed by the fields alone: a chat change keeps the words it leaves under the chat they
  // were typed in, and the chat it opens is kept once its own draft is in the fields.
  // Only a change is kept: the first run (and React's dev rerun) has nothing new to keep.
  const keptFields = useRef<unknown[] | null>(null)
  useEffect(() => {
    const fields = [text, attachments, references, quotes]
    const before = keptFields.current
    keptFields.current = fields
    if (!before || fields.every((field, at) => field === before[at])) return
    composerDrafts.save(storeKey, shownDraft.current)
  }, [text, attachments, references, quotes])

  // The transcript marks the quotes waiting here; a mark's click opens its comment.
  // Before paint: a chat switch never measures the last chat's quotes against the new chat's rows.
  useLayoutEffect(() => quoteDesk?.publish(quotes), [quoteDesk, quotes])
  useEffect(() => () => quoteDesk?.publish([]), [quoteDesk])
  useEffect(() => quoteDesk?.onEdit(n => setEditingQuote(n - 1 < quotesRef.current.length ? n - 1 : null)), [quoteDesk])

  // A quote lands once per request.
  const quoted = useRef<number | null>(null)
  const sendNowRef = useRef<(nextQuotes: ReplyReference[]) => boolean>(() => false)
  useEffect(() => {
    if (!quote || quote.id === quoted.current) return
    quoted.current = quote.id
    if ('draft' in quote) {
      setText(quote.draft)
      setQuotes(quote.quotes ?? [])
      setEditingQuote(null)
    } else if ('reply' in quote) {
      // A chat's quotes add up, numbered in order, and the new one's comment opens to write in (issue 1672).
      const next = manyQuotes ? addingQuote(quotesRef.current, quote.reply) : [quote.reply]
      setQuotes(next)
      if (quote.sendNow) {
        setEditingQuote(null)
        if (sendNowRef.current(next)) {
          area.current?.focus({ preventScroll: true })
          return
        }
        // Not sendable yet (e.g. empty comment and empty draft, or composer disabled): keep the quote accumulated.
        area.current?.focus({ preventScroll: true })
        return
      }
      if (quote.quiet) {
        setEditingQuote(null)
        const n = quoteIndex(next, quote.reply) + 1
        setQuoteAnnouncement({ id: ++quoteAnnouncementSeq.current, text: t('Quote {n}', { n: n > 0 ? n : next.length }) })
        if (quoteAnnouncementTimer.current) clearTimeout(quoteAnnouncementTimer.current)
        quoteAnnouncementTimer.current = window.setTimeout(() => {
          quoteAnnouncementTimer.current = null
          setQuoteAnnouncement(null)
        }, 1500)
        area.current?.focus({ preventScroll: true })
        return
      }
      if (manyQuotes) {
        setEditingQuote(quoteIndex(next, quote.reply))
        return
      }
    } else if ('insert' in quote) {
      const el = area.current
      const at = el ? el.selectionStart : text.length
      const end = el ? el.selectionEnd : text.length
      setText(current => {
        const before = current.slice(0, at)
        const pad = before && !/\s$/.test(before) ? ' ' : ''
        const words = `${pad}${quote.insert} `
        requestAnimationFrame(() => el?.setSelectionRange(at + words.length, at + words.length))
        return `${before}${words}${current.slice(end)}`
      })
      el?.focus()
      return
    } else setText(current => insertQuote(quote.text, current))
    const el = area.current
    if (!el) return
    el.focus()
    requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length))
  }, [quote])

  // Tall enough for its lines, up to the most app.css gives it at any text size. Chromium gives scrollHeight and
  // clientWidth in the field's own pixels, before its zoom, as `height` is: two lines are 40 at 80% and at 170%.
  const fitField = useRef(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  })
  useEffect(() => fitField.current(), [text])
  // Another text size, or a pane of another width, wraps the lines anew.
  useEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = el.clientWidth
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fitField.current()
      // Someone typing at the end of a draft that outgrew its box still sees where they are.
      if (document.activeElement === el && el.selectionEnd === el.value.length) el.scrollTop = el.scrollHeight
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  async function stage(files: File[]) {
    if (!files.length) return
    const limit = attachmentLimitBytes()
    const tooLarge = files.filter(f => f.size > limit)
    const fitting = files.filter(f => f.size <= limit)
    const unread: string[] = []
    // A drop takes focus from the field; keep the place or selection it had, or the end of an unfocused draft.
    const focused = document.activeElement === area.current
    const from = focused ? (area.current?.selectionStart ?? caret) : text.length
    const to = focused ? (area.current?.selectionEnd ?? from) : from
    setNotice(tooLarge.length ? tooLargeMessage(tooLarge.map(f => f.name)) : null)
    setStaging(n => n + 1)
    try {
      const staged = await Promise.all(
        fitting.map(file =>
          stageFile(file, crypto.randomUUID()).catch(() => {
            unread.push(file.name)
            return null
          })
        )
      )
      setAttachments(current => [...current, ...staged.filter((s): s is StagedAttachment => !!s)])
      if (unread.length) setNotice(t("Couldn't read {names}.", { names: unread.join(', ') }))
    } finally {
      setStaging(n => n - 1)
      focusAfterDrop(from, to)
    }
  }

  function focusAfterDrop(from?: number, to = from) {
    // After the drop has finished: the browser's own focus change would otherwise take it back.
    if (focusTimer.current) clearTimeout(focusTimer.current)
    focusTimer.current = window.setTimeout(() => {
      focusTimer.current = null
      const field = area.current
      if (!field || shownKey.current !== storeKey) return
      field.focus()
      if (from !== undefined && to !== undefined) {
        field.setSelectionRange(Math.min(from, field.value.length), Math.min(to, field.value.length))
      }
    }, 0)
  }

  function onReferenceDragOver(event: DragEvent<HTMLDivElement>) {
    if (!isWorkspaceDrag(event.dataTransfer, host)) return
    event.preventDefault()
    const allowed = !!canReferenceWorkspace && !disabled
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
    setDraggingReference(allowed)
  }

  function onReferenceDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    setDraggingReference(false)
  }

  function onReferenceDrop(event: DragEvent<HTMLDivElement>) {
    if (!isWorkspaceDrag(event.dataTransfer, host)) return
    event.preventDefault()
    setDraggingReference(false)
    if (disabled || !canReferenceWorkspace) return
    const reference = droppedWorkspaceReference(event.dataTransfer, host)
    if (!reference) return
    setReferences(current => current.some(item => item.id === reference.id) ? current : [...current, reference])
    focusAfterDrop()
  }

  useEffect(() => {
    if (!draggingReference) return
    const clear = () => setDraggingReference(false)
    window.addEventListener('dragend', clear)
    return () => window.removeEventListener('dragend', clear)
  }, [draggingReference])

  /** Where a screenshot started now goes: this draft, wherever it is by the time the picture is taken. */
  function screenshotForDraft() {
    const asked = storeKey
    return (picture: File) => {
      const key = followKey(asked)
      if (held.current.mounted && held.current.storeKey === key) return void stageRef.current([picture])
      // Another chat is on screen by now: the picture waits in the draft it was taken for.
      if (picture.size > attachmentLimitBytes()) return setNotice(tooLargeMessage([picture.name]))
      void stageFile(picture, crypto.randomUUID()).then(
        staged => composerDrafts.giveBack(key, { text: '', attachments: [staged], quotes: [] }),
        () => setNotice(t("Couldn't read {names}.", { names: picture.name }))
      )
    }
  }

  // Files dropped on the chat around the composer attach too.
  const stageRef = useRef(stage)
  stageRef.current = stage
  // A drop puts the cursor in the message box, so typing goes with the files: stage focuses it once the drop is done (desktop#932).
  useEffect(() => {
    if (stageFiles?.files.length) void stageRef.current(stageFiles.files)
  }, [stageFiles])
  useEffect(() => {
    const zone = dropZone?.current
    if (!zone || !canAttach) return
    let depth = 0
    const over = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    }
    const enter = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event) || disabled) return
      depth++
      setDragging(true)
    }
    const leave = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const drop = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      if (!disabled) void stageRef.current(Array.from(event.dataTransfer?.files ?? []))
    }
    zone.addEventListener('dragover', over)
    zone.addEventListener('dragenter', enter)
    zone.addEventListener('dragleave', leave)
    zone.addEventListener('drop', drop)
    return () => {
      zone.removeEventListener('dragover', over)
      zone.removeEventListener('dragenter', enter)
      zone.removeEventListener('dragleave', leave)
      zone.removeEventListener('drop', drop)
      setDragging(false)
    }
  }, [dropZone, canAttach, disabled])

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!canAttach || disabled) return
    const files = Array.from(event.clipboardData.files)
    if (files.length) {
      event.preventDefault()
      void stage(files)
      return
    }
    const pasted = event.clipboardData.getData('text/plain')
    if (pasted.length > LONG_PASTE_CHARACTERS) {
      event.preventDefault()
      const paste = stagePaste(pasted, crypto.randomUUID())
      if (paste.size > attachmentLimitBytes()) {
        // Too big to go as a file, and megabytes in the field stall every key: it's left out, and the notice says why.
        setNotice(tooLargeMessage([displayName(paste.name)]))
        return
      }
      setNotice(null)
      setAttachments(current => [...current, paste])
    }
  }

  function remove(id: string) {
    setAttachments(current => current.filter(a => a.id !== id))
    setNotice(null)
    area.current?.focus()
  }

  /** Paste as text: the paste's words, as its editor has them, go back in the field after what was typed. */
  function unpaste(item: StagedAttachment, words: string) {
    setViewingId(null)
    setNotice(null)
    setAttachments(current => current.filter(a => a.id !== item.id))
    setText(current => joinedWithPaste(current, words))
    area.current?.focus()
  }

  /** A paste's editor closed: its edits are kept as the attachment, and a paste left without words is removed, as × does. */
  function keepPaste(item: StagedAttachment, words: string) {
    setViewingId(null)
    area.current?.focus()
    if (words === item.pastedText) return
    if (!words.trim()) {
      setNotice(null)
      setAttachments(current => current.filter(a => a.id !== item.id))
      return
    }
    const edited = restagePaste(item, words)
    if (edited.size > attachmentLimitBytes()) {
      // Grown past what a file may be: the paste stays as it was.
      setNotice(tooLargeMessage([displayName(item.name)]))
      return
    }
    setNotice(null)
    setAttachments(current => current.map(a => (a.id === item.id ? edited : a)))
  }

  // `/` and the start of a name: Hermes' commands that fit, until a space or Esc.
  const suggestions = commands?.length && /^\/[^\s/]*$/.test(text) && text !== dismissed ? suggestCommands(commands, text) : []
  const picked = suggestions[Math.min(highlight, suggestions.length - 1)]
  // `@` and the start of a name, where the caret is: the bots (or a room's members) that fit, until a space or Esc.
  const [caret, setCaret] = useState(0)
  const choices = useMemo(() => mentions ?? (mentionBots ? botMentionChoices(mentionBots) : []), [mentions, mentionBots])
  const tagging = choices.length && !picked && text !== dismissed ? mentionQueryAt(text, Math.min(caret, text.length)) : null
  const tagged = tagging ? filterMentionChoices(choices, tagging.query).slice(0, 8) : []
  const pickedTag = tagged[Math.min(highlight, tagged.length - 1)]
  /** Which choice the open list's keys are on, or -1 with no list. */
  const choiceAt = picked ? suggestions.indexOf(picked) : pickedTag ? tagged.indexOf(pickedTag) : -1
  const [mentionMenu, setMentionMenu] = useState(false)
  useEffect(() => {
    if (!mentionMenu) return
    const close = () => setMentionMenu(false)
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [mentionMenu])
  useEffect(() => setHighlight(0), [text])

  // The row of chips gives up room in a fixed order as the box narrows (state/composerFold.ts, desktop#1156):
  // measured on each width and each change to what the row holds, the last fold drawing the "…" chip.
  const row = useRef<HTMLDivElement>(null)
  const [allFolded, setAllFolded] = useState(false)
  const [moreMenu, setMoreMenu] = useState(false)
  // Send's one-message choice of Steer, Queue or Interrupt: only while a turn runs, and only in a chat.
  const [busyMenu, setBusyMenu] = useState(false)
  const busyOfferedRef = useRef(false)
  const busyMenuOpen = useRef(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Set when a hold opened the menu, so the release's click that follows doesn't also send.
  const heldOpen = useRef(false)
  const sendButton = useRef<HTMLButtonElement>(null)
  const busyMenuRef = useRef<HTMLDivElement>(null)
  const clearHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = null
  }
  useEffect(() => clearHold, [])
  busyMenuOpen.current = busyMenu
  useEffect(() => {
    if (!busyMenu) return
    busyMenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const close = () => setBusyMenu(false)
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setBusyMenu(false)
      sendButton.current?.focus()
    }
    // However the hold ends, its release's click (if any) has come by the next turn of the loop.
    const released = () => void setTimeout(() => (heldOpen.current = false), 0)
    window.addEventListener('click', close)
    window.addEventListener('pointerup', released)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerup', released)
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [busyMenu])
  const BUSY_HOLD_MS = 450
  const contextPercent = Math.round(context?.percent ?? 0)
  // The cache chip's countdown changes its width without the composer drawing again, so the row is measured on it too.
  const cacheShown = usePromptCacheState(promptCacheShown ? promptCache : undefined)
  const fold = useCallback(() => {
    if (row.current) setAllFolded(foldComposerRow(row.current) === COMPOSER_FOLDS)
  }, [])
  useEffect(() => {
    const watched = row.current
    if (!watched || typeof ResizeObserver === 'undefined') return
    let frame = 0
    // Next frame, so the folds' own redraw isn't reported back inside the observer's turn.
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fold)
    })
    watch.observe(watched)
    // The chips' font may land after the first measure.
    void document.fonts?.ready.then(fold)
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [fold])
  useLayoutEffect(fold, [
    fold,
    model,
    effort,
    approval?.mode,
    contextPercent,
    !!onContext,
    promptCache,
    promptCacheShown,
    cacheShown.live,
    cacheShown.timeLeft,
    speed?.rate,
    project?.label,
    cwd,
    running,
    enterSends,
    canAttach,
    !!voice,
    !!screenshot,
    !!mentionBots?.length
  ])
  // Another chat's draft in the box: menus opened for the last one close.
  useEffect(() => {
    setMoreMenu(false)
    setMentionMenu(false)
  }, [storeKey])
  // Unfolded again (a wider box), the menu has nothing left to list.
  useEffect(() => {
    if (!allFolded) setMoreMenu(false)
  }, [allFolded])
  useEffect(() => {
    if (!moreMenu) return
    const close = () => setMoreMenu(false)
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [moreMenu])
  // Leading spaces aside, as a chat reads a command; only while the message can go (issue 3657).
  const showsSlashNote = !!slashNote && !disabled && text.trimStart().startsWith('/')

  // Staged files, a note, a reply chip or the suggestions: a small window makes room for them. The Viewing chip sits in
  // the files' row and isn't counted: the page goes along without being something the user staged.
  const staged = attachments.length > 0 || references.length > 0 || staging > 0 || !!notice || !!compressing || quotes.length > 0 || !!picked || !!pickedTag || !!showsSlashNote

  // While I pause: the draft, asked about once after the chosen pause; its guesses count only while it stays the same.
  const [draftGuess, setDraftGuess] = useState<(DraftGuesses & { draft: string }) | null>(null)
  // The suggestion list on show, for Alt (Option) 1 to 9, and when it changed: a click or key in its first 0.4 s is ignored.
  const trayItemsRef = useRef<SuggestionItem[] | null>(null)
  const trayShownAt = useRef(0)
  const askedDraft = useRef<string | null>(null)
  const latestText = useRef(text)
  // Words, or a file, reference or quote staged (or one on its way, or words being dictated): a card's send or a follow-up would go in the draft's place and take them along.
  const drafting = !!text.trim() || attachments.length > 0 || references.length > 0 || quotes.length > 0 || staging > 0 || recorder.recording || transcribing
  useEffect(() => onDrafting?.(drafting), [drafting, onDrafting])
  latestText.current = text
  useEffect(() => {
    if (draftGuess && draftGuess.draft !== text) setDraftGuess(null)
    if (!onDraftPause || staged || running || disabled || !askable(text) || askedDraft.current === text) return
    const timer = window.setTimeout(() => {
      askedDraft.current = text
      void onDraftPause(text).then(guess => {
        if (guess && latestText.current === text && (guess.next.length || guess.replies.length)) setDraftGuess({ ...guess, draft: text })
      })
    }, pauseDelay() * 1000)
    return () => window.clearTimeout(timer)
  }, [text, onDraftPause, staged, running, disabled])
  // A draft's guesses made under While I pause instructions since edited go, in this window or another.
  useEffect(() => {
    const drop = () => {
      setDraftGuess(null)
      askedDraft.current = null
    }
    const edited = (e: Event) => {
      if ((e as CustomEvent).detail === 'draft') drop()
    }
    const stored = (e: StorageEvent) => {
      if (e.key === instructionsKey('draft')) drop()
    }
    window.addEventListener(INSTRUCTIONS_EVENT, edited)
    window.addEventListener('storage', stored)
    return () => {
      window.removeEventListener(INSTRUCTIONS_EVENT, edited)
      window.removeEventListener('storage', stored)
    }
  }, [])
  useEffect(() => {
    onStagedChange?.(staged)
  }, [staged, onStagedChange])

  /** A row picked from the @ list: its tag in place of the `@` being typed, the caret after it. */
  function pickMention(choice: MentionChoice) {
    if (!tagging) return
    const end = Math.min(caret, text.length)
    const tag = `@${choice.tag} `
    const next = text.slice(0, tagging.start) + tag + text.slice(end).replace(/^\s/, '')
    const at = tagging.start + tag.length
    setText(next)
    setCaret(at)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(at, at)
    })
  }

  /** Mention a Bot: the same tag the @ list puts in, at the end of the draft. */
  function mentionBot(bot: Bot) {
    const next = insertingMention(text, bot)
    setText(next)
    setCaret(next.length)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(next.length, next.length)
    })
  }

  /** A pick only puts the command in the field, with a space for its words. */
  function pick(command: SlashCommand) {
    setText(`/${command.name} `)
    area.current?.focus()
  }

  // A comment on a quote is words to send, with nothing typed under the quotes.
  const hasContent = text.trim().length > 0 || attachments.length > 0 || references.length > 0 || quotes.some(q => q.comment?.trim())
  // Send waits while a dictation runs, until its words are in the draft to read over (Eric, 2026-10-26).
  const dictating = recorder.recording || transcribing
  const canSend = !disabled && hasContent && staging === 0 && !dictating
  const sendEnabled = !disabled && staging === 0 && !dictating
  useLayoutEffect(() => {
    quoteDesk?.publishSendState(sendEnabled, hasContent)
  }, [quoteDesk, sendEnabled, hasContent])
  useEffect(() => () => {
    if (quoteAnnouncementTimer.current) clearTimeout(quoteAnnouncementTimer.current)
  }, [])
  // Offered only where a mode means something: a chat's turn is running, the message can go, its files (if any) can stop
  // the reply, and it is not a slash command (its send drops the mode; with files it goes as a message). A reply takes
  // no files, so those never steer.
  const hasFiles = attachments.length > 0
  const busyOffered = !!chooseBusyMode && running && canSend && (hasFiles ? !!filesInterrupt : !looksLikeSlashCommand(text))
  const busyModes: readonly BusyMode[] = hasFiles ? ['queue', 'interrupt'] : ['steer', 'queue', 'interrupt']
  busyOfferedRef.current = busyOffered
  // What a plain send does here. Files wait their turn unless they can stop the reply.
  const plainMode: BusyMode | undefined = busyOffered || (hasFiles && !!chooseBusyMode && running && canSend) ? (hasFiles && !(filesInterrupt && busyMode === 'interrupt') ? 'queue' : busyMode) : undefined
  const hint = plainMode ? `${t('Sends as {mode}', { mode: busyModeName(plainMode) })} · ${t('Esc stops')}` : running ? t('Esc stops') : enterSends ? t('Enter sends · Shift Enter new line') : onMac() ? t('⌘ Enter sends · Enter new line') : t('Ctrl Enter sends · Enter new line')
  // Its words change with the draft while a bot works, and a longer one pushed Send out of the box.
  useLayoutEffect(fold, [fold, hint])
  // Hermes pauses the chat's goal for words the running turn takes in, steered or redirected (`pause_interrupted_goal`,
  // Hermes 1.0.8+; an older one doesn't, hence "can"). Queued words, and files, run as a turn of their own and the goal
  // goes on after it. `hermes dashboard` (no `filesInterrupt`) never pauses it.
  const canPauseGoal = (mode: BusyMode | undefined) => !!goalActive && !!filesInterrupt && !hasFiles && (mode === 'steer' || mode === 'interrupt')
  const pausesGoal = canPauseGoal(plainMode)
  // No longer offered, or another chat's draft: a hold under way, an open menu and a held-open mark all end.
  useEffect(() => {
    if (busyOffered) return
    clearHold()
    heldOpen.current = false
    // The menu had the focus and has gone, so it goes back to the message box, as after a pick.
    if (busyMenuOpen.current) area.current?.focus()
    busyMenuOpen.current = false
    setBusyMenu(false)
  }, [busyOffered])
  useEffect(() => {
    clearHold()
    heldOpen.current = false
    setBusyMenu(false)
  }, [storeKey])

  // What the composer holds now, for a send that waited on a plugin (below).
  const held = useRef({ text, storeKey, attachments, references, quotes, mounted: true })
  held.current = { text, storeKey, attachments, references, quotes, mounted: held.current.mounted }
  useEffect(() => {
    held.current.mounted = true
    return () => {
      held.current.mounted = false
    }
  }, [])
  function pickBusy(mode: BusyMode) {
    if (!busyOfferedRef.current || !busyMenuOpen.current) return
    heldOpen.current = false
    busyMenuOpen.current = false
    setBusyMenu(false)
    area.current?.focus()
    send(mode)
  }
  function send(mode?: BusyMode, overrideQuotes?: ReplyReference[]): boolean {
    const activeQuotes = overrideQuotes ?? quotes
    const activeHasContent = text.trim().length > 0 || attachments.length > 0 || references.length > 0 || activeQuotes.some(q => q.comment?.trim())
    const activeCanSend = !disabled && activeHasContent && staging === 0 && !dictating
    if (!activeCanSend) return false
    const problem = attachments.length ? (checkAttachments?.(attachments) ?? null) : null
    if (problem) {
      setNotice(problem)
      return false
    }
    // A Hermes Desktop plugin's `composer.middleware` reads the words first: it may rewrite them, or stop the send, and
    // then the draft stays. Nothing goes if the draft (its words, files, references or reply) or the chat changed while
    // it was reading, or the composer closed. A handler that never answers is passed over after a few seconds
    // (plugins/composerPieces.ts), so the wait always ends.
    const contributions = $contributions.get()
    if (!hasComposerMiddleware(contributions)) {
      sendWords(text, storeKey, mode, activeQuotes)
      return true
    }
    if ([...pluginsReading.current].some(each => each.key === storeKey)) return false
    const reading = { key: storeKey }
    pluginsReading.current.add(reading)
    if (overrideQuotes) held.current = { ...held.current, quotes: activeQuotes }
    // What this call saw, not what the composer holds by now: the two must still agree when the plugins have answered.
    const asked = { text, storeKey, attachments, references, quotes: activeQuotes }
    void runComposerMiddleware(contributions, { text })
      .catch(() => ({ text }))
      .then(next => {
        const key = reading.key
        pluginsReading.current.delete(reading)
        if (next && stillTheDraftAsked({ ...asked, storeKey: key }, held.current)) sendWords(next.text, key, mode, activeQuotes)
      })
      .catch(error => console.error('[composer] a send after the plugins read it failed', error))
    return true
  }
  sendNowRef.current = (nextQuotes: ReplyReference[]) => {
    const activeHasContent = text.trim().length > 0 || attachments.length > 0 || references.length > 0 || nextQuotes.some(q => q.comment?.trim())
    const activeCanSend = !disabled && activeHasContent && staging === 0 && !dictating
    const activeMode: BusyMode | undefined =
      activeCanSend && chooseBusyMode && running
        ? hasFiles
          ? filesInterrupt && busyMode === 'interrupt'
            ? busyMode
            : 'queue'
          : !looksLikeSlashCommand(text)
            ? busyMode
            : undefined
        : undefined
    return send(activeMode, nextQuotes)
  }

  /**
   * Sends the draft as `outgoing`: the draft's own words, or a plugin's rewrite of them. `sentKey` is the draft's key now,
   * which a send that waited on the plugins passes, since this render's may have moved.
   */
  function sendWords(outgoing: string, sentKey = storeKey, mode?: BusyMode, overrideQuotes?: ReplyReference[]) {
    const activeQuotes = overrideQuotes ?? quotes
    const replying = activeQuotes.length > 0 && carriesReply(text, attachments.length > 0)
    // With an attachment, a slash-prefixed draft goes as a message. Only a dispatched command leaves references staged.
    const sendingReferences = attachments.length || !looksLikeSlashCommand(text) ? references : []
    const sent: ComposerDraft = { text, attachments, references: sendingReferences, quotes: activeQuotes }
    const message = appendWorkspacePaths(outgoing, sendingReferences)
    const words = address ? address(message) : message
    const noted = noteSent(sentKey, text)
    setCorrectionOffer(takeCorrections(sentKey, text))
    const reply = replying && wrapReply ? activeQuotes[0] : undefined
    const wrapped = replying ? (wrapReply ? wrapReply(activeQuotes[0]!, words.trim()) : quotedMessage(activeQuotes, words.trim())) : words
    const extras: SendExtras = { ...(reply?.threadId ? { replyThreadId: reply.threadId } : {}), ...(mode ? { busyMode: mode } : {}) }
    const outcome = mode ? onSend(wrapped, attachments, extras) : reply?.threadId ? onSend(wrapped, attachments, { replyThreadId: reply.threadId }) : onSend(wrapped, attachments)
    // A refused send (a bot chat's reset with attachments) gives the draft back too, attachments included.
    // It goes back by its chat, not to this composer, which may have closed or been replaced by then (desktop#1112),
    // and to the chat's own key once Hermes named the chat the send made (desktop#1130).
    if (outcome) {
      const out = { key: sentKey }
      outSends.current.add(out)
      void outcome.then(went => {
        outSends.current.delete(out)
        // The words are back in the box, so their note goes (the next line is pinned by offScreenCallRefusal.test.ts).
        if (noted && sendDidNotGo(went)) forgetSent(out.key, text)
        if (sendDidNotGo(went)) composerDrafts.giveBack(out.key, sent)
      }, () => {
        // A send that threw on its way gave nothing back: its words go back to its chat, as a refused one's do.
        outSends.current.delete(out)
        if (noted) forgetSent(out.key, text)
        composerDrafts.giveBack(out.key, sent)
      })
    }
    setText('')
    setAttachments([])
    if (sendingReferences.length) setReferences([])
    setNotice(null)
    // A slash command leaves the quotes attached for the next message.
    if (replying) {
      setQuotes([])
      setEditingQuote(null)
    }
  }

  /**
   * Words a plugin sends with `host.composer.submit`, as if typed and sent: the plugins' middleware reads them first,
   * and the draft in the box stays as it is. False while the box can't send.
   */
  function submitFromPlugin(words: string): boolean {
    if (disabled || !held.current.mounted) return false
    const go = (outgoing: string) => {
      const message = address ? address(outgoing) : outgoing
      void Promise.resolve(onSend(message, [])).catch(error => console.error('[composer] a plugin’s send failed', error))
    }
    const contributions = $contributions.get()
    if (!hasComposerMiddleware(contributions)) {
      go(words)
      return true
    }
    // The chat it was asked in: if the box shows another chat when the plugins answer, nothing goes.
    const asked = storeKey
    void runComposerMiddleware(contributions, { text: words })
      .catch(() => ({ text: words }))
      .then(next => {
        if (next && held.current.mounted && held.current.storeKey === followKey(asked)) go(next.text)
      })
      .catch(error => console.error('[composer] a plugin’s send after the plugins read it failed', error))
    return true
  }

  // `host.composer` reaches this box while it shows the main window's chat, the chat beside it or a chat window's (plugins/composerBus.ts).
  const busSessions = pluginSessions?.filter(Boolean).join('\n')
  // The ids live with the send, so an address and the chat it sends from never come from different renders.
  const bus = useRef({ text, disabled, submitFromPlugin, setText, setCaret, sessions: busSessions })
  bus.current = { text, disabled, submitFromPlugin, setText, setCaret, sessions: busSessions }
  const surfaceRef = useRef<ComposerSurface | null>(null)
  useEffect(() => {
    if (busSessions === undefined) return
    const place = (next: string, at: number) => {
      bus.current.setText(next)
      bus.current.setCaret(at)
      requestAnimationFrame(() => {
        area.current?.focus()
        area.current?.setSelectionRange(at, at)
      })
    }
    const surface: ComposerSurface = {
      sessions: () => (bus.current.sessions ? bus.current.sessions.split('\n') : []),
      primary: pluginPrimary,
      visible: () => composerShown(area.current),
      getDraft: () => bus.current.text,
      setDraft: words => place(words, words.length),
      insertText: (words, mode) => {
        const el = area.current
        const current = bus.current.text
        const at = el && document.activeElement === el ? el.selectionStart : current.length
        const next = insertedDraft(current, words, mode, at)
        place(next.text, next.caret)
      },
      submit: words => bus.current.submitFromPlugin(words),
      focus: () => area.current?.focus()
    }
    surfaceRef.current = surface
    const leave = joinComposerBus(surface)
    // Rebuilt while the caret is in it (a resumed chat's id landing): still the box last typed in.
    if (area.current && document.activeElement === area.current) noteComposerFocus(surface)
    return () => {
      leave()
      surfaceRef.current = null
    }
  }, [busSessions, pluginPrimary])

  const sentNow = useRef(sendNow)
  useEffect(() => {
    if (sendNow === sentNow.current) return
    sentNow.current = sendNow
    send()
  }, [sendNow])

  useEffect(() => {
    if (recorder.error === 'denied') setNotice(t("CollaborativeIA can't use the microphone. Allow it for CollaborativeIA in your computer's privacy settings, then try again."))
    else if (recorder.error === 'missing') setNotice(t('No microphone found.'))
    else if (recorder.error) setNotice(recorder.error)
  }, [recorder.error])

  /** Words typed in where the caret is. */
  const typeInRef = useRef(typeIn)
  typeInRef.current = typeIn
  function typeIn(words: string) {
    const el = area.current
    setText(current => {
      const at = el && document.activeElement === el ? el.selectionStart : current.length
      const before = current.slice(0, at)
      const pad = before && !/\s$/.test(before) ? ' ' : ''
      const next = `${before}${pad}${words}${current.slice(at)}`
      const caret = at + pad.length + words.length
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(caret, caret)
      })
      return next
    })
  }

  // Kept recordings for this host and profile, offered above the composer with Retry and Delete.
  const clipProfile = voice?.profile ?? ''
  /** Hermes' words so far while a recording streams to it, shown in the strip (liveDictation.ts). */
  const [liveWords, setLiveWords] = useState('')
  const startRecording = () => {
    setLiveWords('')
    return recorder.start({ live: { host, profile: voice?.profile, onPartial: setLiveWords } })
  }
  useEffect(() => void dictationClips.load(), [])
  useSyncExternalStore(
    listener => dictationClips.subscribe(listener),
    () => dictationClips.version
  )
  const [uploading, setUploading] = useState<ReadonlySet<string>>(new Set())
  const offeredClips = voice ? dictationClips.offered(host, clipProfile, uploading) : []
  const busyWith = (id: string, on: boolean) =>
    setUploading(current => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  /** The dictation Transcribing waits on; Cancel lets it go (its recording stays for Retry). */
  const waitingOn = useRef<string | null>(null)

  /**
   * One upload of a kept recording. Its words go to the draft that was on
   * screen when it started, even if another chat opened meanwhile; a
   * recording Hermes heard nothing in goes when short and stays when long.
   */
  async function deliver(clip: DictationClip, retries: boolean, live?: Promise<string | null>) {
    const forKey = storeKey
    busyWith(clip.id, true)
    try {
      const upload = () => transcribe(clip.base64, clip.mime, clip.profile || undefined)
      // Its live words when it streamed, else the upload (with retries for a fresh dictation).
      const words = await heardWords(live, () => (retries ? withRetries(upload, sleep) : upload()))
      const cancelled = retries && waitingOn.current !== clip.id
      if (!words) {
        if (!keepsAfter(words, clip.duration)) await dictationClips.release(clip.id)
        if (!cancelled) setNotice(t("Hermes didn't hear any words."))
        return
      }
      await dictationClips.release(clip.id)
      if (forKey === storeKey) dictatedInto.current = forKey
      // By its chat, like a failed send: this composer may have closed or been replaced since (desktop#1112).
      composerDrafts.addWords(forKey, words)
      setNotice(null)
    } catch (e) {
      setNotice(t("Hermes couldn't transcribe that: {error}", { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      busyWith(clip.id, false)
    }
  }

  /** The recording's words, typed in where the caret is. It's written to this computer before it goes to Hermes. */
  async function dictate() {
    const recording = await recorder.stop()
    if (!recording) return
    const clip: DictationClip = {
      id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      host,
      profile: clipProfile,
      mime: recording.mime,
      base64: await blobToBase64(recording.blob),
      duration: recording.duration,
      created: Date.now()
    }
    setTranscribing(true)
    waitingOn.current = clip.id
    try {
      await dictationClips.keep(clip)
      await deliver(clip, true, recording.live)
    } finally {
      if (waitingOn.current === clip.id) {
        waitingOn.current = null
        setTranscribing(false)
      }
    }
  }

  /**
   * The recording as a voice message: the audio as a file, and what Hermes heard as the prompt. It goes to this chat as
   * Send is clicked, with the words following once Hermes has heard them, so a chat opened meanwhile never gets it.
   * With a reply running, During a response decides, as for typed words (useChat.ts send). The files attached here go
   * with it, as they do with typed words (hermes-conduit 5631).
   */
  async function sendVoice() {
    const files = attachments
    const recording = await recorder.stop()
    if (!recording) return
    setTranscribing(true)
    // The note goes to the chat the message goes to, not to the one this composer shows once Hermes has heard it
    // (desktop issue 1523), and to the chat's own key once Hermes named the chat a New Chat's send made.
    const out = { key: storeKey }
    outSends.current.add(out)
    let wordsOut = false
    try {
      const base64 = await blobToBase64(recording.blob)
      const extension = recording.mime.includes('ogg') ? 'ogg' : recording.mime.includes('mp4') ? 'm4a' : 'webm'
      const file: StagedAttachment = {
        id: `voice-${Date.now()}`,
        name: voiceFileName(extension),
        kind: 'file',
        mime: recording.mime,
        size: recording.blob.size,
        base64
      }
      // Another chat opened while the audio was read: it isn't that chat's message. It waits in its own chat's
      // draft, as one that didn't go does, rather than being lost.
      if (previousKey.current !== out.key) {
        composerDrafts.giveBack(out.key, { text: '', attachments: [file], quotes: [] })
        if (file.size > attachmentLimitBytes()) setNotice(voiceTooLargeMessage())
        return
      }
      if (file.size > attachmentLimitBytes()) {
        setNotice(voiceTooLargeMessage())
        return
      }
      // Words help every model; without them the file still goes, as the phone sends it. Whether Hermes writes them
      // as the message arrives or this uploads the recording for them first is the send's to say (useChat.ts).
      let settle: (heard: string) => void = () => undefined
      const words = new Promise<string>(resolve => (settle = resolve)).then(heard => heard.trim())
      const live = streamedWords(recording.live).catch(() => '')
      let hearing = false
      const hear = () => {
        if (hearing) return
        hearing = true
        void live
          .then(heard => heard || transcribe(base64, recording.mime, voice?.profile))
          .catch(() => '')
          .then(settle)
      }
      wordsOut = true
      setAttachments(current => current.filter(a => !files.includes(a)))
      const went = Promise.resolve(onSend(voicePromptText(recording.duration, ''), [file, ...files], { voiceWords: { seconds: recording.duration, words, arrival: { live, hear, wrote: settle } } })).then(
        outcome => !sendDidNotGo(outcome),
        error => {
          console.error('[composer] a voice message’s send failed', error)
          return false
        }
      )
      // A send that ended before anyone heard it has no words coming.
      void went.then(() => {
        if (!hearing) settle('')
      })
      // Its words are noted for recall once heard, and forgotten again if it didn't go, as a typed send's are.
      // One that didn't go comes back to its chat's draft, the recording as its file and what Hermes heard as its
      // words, as a typed send's words and files do: a dashboard switch while Hermes heard it refuses the rest of
      // its send, and the recording was never lost without a trace again (desktop issue 1589).
      void words.then(async heard => {
        const noted = noteSent(out.key, heard)
        const sent = await went
        if (noted && !sent) forgetSent(out.key, heard)
        if (!sent) composerDrafts.giveBack(out.key, { text: heard, attachments: [file, ...files], quotes: [] })
        outSends.current.delete(out)
      })
      setNotice(null)
    } finally {
      if (!wordsOut) outSends.current.delete(out)
      setTranscribing(false)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Alt+1 to Alt+9 (Option on a Mac) picks a suggestion: Ctrl+1 to Ctrl+7 already go to the sections.
    const keyed = suggestionKey(event.nativeEvent)
    const suggestion = keyed !== null ? trayItemsRef.current?.[keyed] : undefined
    if (suggestion && !event.nativeEvent.isComposing) {
      event.preventDefault()
      pickSuggestion(suggestion)
      return
    }
    // ⌘Enter while it records is the voice message's, answered by the recording's own listener (state/recordKey.ts),
    // before an open suggestion list could take it too.
    if (recorder.recording && canAttach && sendsVoice(event.nativeEvent, onMac())) return
    if (pickedTag && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setHighlight(h => (Math.min(h, tagged.length - 1) + step + tagged.length) % tagged.length)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        pickMention(pickedTag)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissed(text)
        return
      }
    }
    if (picked && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setHighlight(h => (Math.min(h, suggestions.length - 1) + step + suggestions.length) % suggestions.length)
        return
      }
      // Tab takes the highlighted command; Enter does too, unless it's already what's typed.
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && text.slice(1).toLowerCase() !== picked.name)) {
        event.preventDefault()
        pick(picked)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissed(text)
        return
      }
    }
    // Up at the very start of the box, and Down from the end of a recalled message, walk what was sent (desktop#1403).
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.nativeEvent.isComposing && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const field = event.currentTarget
      const recalled = recallStep(storeKey, text, event.key === 'ArrowUp' ? -1 : 1, { start: field.selectionStart, end: field.selectionEnd })
      if (recalled !== null) {
        event.preventDefault()
        setText(recalled)
        // Up lands at the start so the next Up goes on; Down lands at the end so the next Down does.
        const at = event.key === 'ArrowUp' ? 0 : recalled.length
        requestAnimationFrame(() => field.setSelectionRange(at, at))
        return
      }
    }
    if (enterSendsNow(event.nativeEvent, enterSends, onMac())) {
      event.preventDefault()
      // Return ends a dictation running, and its words land in the draft rather than going.
      if (recorder.recording) void dictate()
      else send()
    } else if (event.key === 'Escape' && running) {
      event.preventDefault()
      onStop()
    }
  }

  // ⌘⇧R (state/recordKey.ts): a recording here as the microphone button starts one, or the running one ended as Enter
  // ends it, Dictate. The focus goes to the field, so Enter and ⌘Enter reach it.
  const wrap = useRef<HTMLDivElement>(null)
  const recordKey = useRef(() => {})
  recordKey.current = () => {
    if (transcribing) return
    if (recorder.recording) {
      void dictate()
      return
    }
    if (!voice || disabled) return
    setNotice(null)
    recorder.clearError()
    void startRecording()
    area.current?.focus()
  }
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const press = () => recordKey.current()
    el.addEventListener(RECORD_EVENT, press)
    return () => el.removeEventListener(RECORD_EVENT, press)
  }, [])
  // ⌘Enter while it records sends it as a voice message, wherever the focus is in the page (the strip's buttons, too).
  const voiceKey = useRef(() => {})
  voiceKey.current = () => void sendVoice()
  useEffect(() => {
    if (!recorder.recording || !canAttach) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!sendsVoice(event, onMac())) return
      // A kept chat can be inert or hidden by CSS while Code uses the same Workbench.
      // Leave the key to the visible pane rather than sending its hidden recording.
      if (!composerShown(wrap.current)) return
      event.preventDefault()
      voiceKey.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [recorder.recording, canAttach])

  // A suggested reply is words the user sent, so Up recalls it like a typed one.
  const sendSuggestion = onSuggestion
    ? (reply: string) => {
        noteSent(storeKey, reply)
        onSuggestion(reply)
      }
    : undefined
  const chips = guessed?.length && onSuggestion && !text.trim() && !staged && !running && !disabled ? guessed : null
  const fill = (value: string) => {
    setText(value)
    requestAnimationFrame(() => {
      const field = area.current
      if (field) {
        field.focus()
        field.setSelectionRange(value.length, value.length)
      }
    })
  }
  const paused = draftGuess && draftGuess.draft === text && onSuggestion && !chips && !staged && !running && !disabled ? draftGuess : null
  // Every suggestion sits in one list inside the composer (Eric 2026-12-16, mockup F): continuations, then replies.
  const trayItems: SuggestionItem[] | null = chips
    ? chips.map(reply => ({ kind: 'reply' as const, text: reply }))
    : paused
      ? [...paused.next.map(words => ({ kind: 'next' as const, text: words })), ...paused.replies.map(reply => ({ kind: 'reply' as const, text: reply }))]
      : null
  trayItemsRef.current = trayItems
  const trayKey = trayItems?.map(item => `${item.kind}:${item.text}`).join('\n') ?? ''
  useEffect(() => {
    trayShownAt.current = performance.now()
  }, [trayKey])
  const pickSuggestion = (item: SuggestionItem, edit = false) => {
    if (performance.now() - trayShownAt.current < TAP_GUARD_MS) return
    if (item.kind === 'next') fill(text + item.text)
    else if (edit) fill(item.text)
    else {
      setText('')
      sendSuggestion!(item.text)
      // A row picked with the mouse leaves focus in the field, so Alt+1 sends from the next list too.
      requestAnimationFrame(() => area.current?.focus())
    }
  }
  return (
    <div className="composer-wrap" ref={wrap} data-recording={recorder.recording ? '' : undefined}>
      <div
        className={`composer${dragging || draggingReference ? ' dropping' : ''}`}
        onDragOver={onReferenceDragOver}
        onDragLeave={onReferenceDragLeave}
        onDrop={onReferenceDrop}
      >
        {dragging || draggingReference ? (
          <div className="drop-hint">
            <Icon name="paperclip" />
            {draggingReference ? t('Drop to reference') : t('Drop to attach')}
          </div>
        ) : null}
        <SuggestionTray items={trayItems} onPick={pickSuggestion} />
        {attachments.length || references.length || staging || browserPage ? (
          <div className="staged">
            {browserPage ? (
              // The page beside the chat goes with the message like a file does, so it's a chip among them.
              <span className="staged-chip viewing-chip" title={t('This page goes with your message, with what you selected on it ({site}).', { site: browserPage.site })}>
                {browserPage.working ? <Orb state="searching" /> : <Icon name="globe" />}
                <span className="viewing-chip-label">{t('Viewing')}</span>
                <span className="staged-name">{browserPage.title}</span>
                <button className="staged-remove" aria-label={t('Leave the page out')} title={t('Leave the page out')} onClick={browserPage.onLeaveOut}>
                  <Icon name="close" />
                </button>
              </span>
            ) : null}
            {/* What the user marked on that page, by the number each has there: "is 1 cheaper than 2?" */}
            {browserPage?.marks?.map(mark => (
              <span key={mark.n} className="staged-chip mark-chip">
                <span className="mark-chip-n">{mark.n}</span>
                <span className="staged-name">{mark.label}</span>
                <button className="staged-remove" aria-label={t('Remove Mark {n}', { n: String(mark.n) })} title={t('Remove Mark {n}', { n: String(mark.n) })} onClick={() => browserPage.onUnmark?.(mark.n)}>
                  <Icon name="close" />
                </button>
              </span>
            ))}
            {attachments.map(a => (
              <span key={a.id} className="staged-chip" title={a.pastedText !== undefined ? (disabled ? t('Click to read the pasted text') : t('Click to read or edit the pasted text')) : t('Preview {name}', { name: a.name })}>
                {a.pastedText !== undefined ? (
                  // A long paste's chip shows its first words and opens it to read or edit, as on the phone.
                  <button className="staged-open" aria-label={t('Pasted text: {preview}', { preview: pastePreview(a.pastedText) })} onClick={() => setViewingId(a.id)}>
                    <Icon name="file" />
                    <span className="staged-name">{pastePreview(a.pastedText) || displayName(a.name)}</span>
                  </button>
                ) : (
                  <button className="staged-open" aria-label={t('Preview {name}', { name: displayName(a.name) })} onClick={() => setViewingId(a.id)}>
                    {a.kind === 'image' ? <img src={`data:${a.mime};base64,${a.base64}`} alt="" /> : <Icon name="file" />}
                    <span className="staged-name">{displayName(a.name)}</span>
                  </button>
                )}
                <button className="staged-remove" aria-label={t('Remove {name}', { name: displayName(a.name) })} onClick={() => remove(a.id)}>
                  <Icon name="close" />
                </button>
              </span>
            ))}
            {references.map(reference => (
              <span key={reference.id} className="staged-chip workspace-reference-chip" title={reference.path}>
                {reference.kind === 'image'
                  ? <ReferenceThumbnail reference={reference} />
                  : <Icon name={reference.kind === 'folder' ? 'folder' : 'file'} />}
                <span className="staged-name">{reference.name}</span>
                <span className="viewing-chip-label">{t('Reference')}</span>
                <button
                  className="staged-remove"
                  aria-label={t('Remove {name}', { name: reference.name })}
                  onClick={() => {
                    setReferences(current => current.filter(item => item.id !== reference.id))
                    area.current?.focus()
                  }}
                >
                  <Icon name="close" />
                </button>
              </span>
            ))}
            {staging ? <span className="staged-chip busy">{t('Attaching…')}</span> : null}
          </div>
        ) : null}
        {/* FileViewer portals itself (OverWindow). */}
        {viewing?.pastedText !== undefined ? (
          <PastedTextEditor key={viewing.id} text={viewing.pastedText} readOnly={disabled} onDone={words => keepPaste(viewing, words)} onInsert={words => unpaste(viewing, words)} />
        ) : viewing ? (
          <FileViewer file={{ staged: viewing }} name={displayName(viewing.name)} onClose={closeViewer} />
        ) : null}
        {picked ? (
          <div className="slash-suggestions" id={`${fieldId}-list`} role="listbox" aria-label={t('Slash commands')}>
            {suggestions.map((command, i) => (
              <button
                key={command.name}
                id={`${fieldId}-choice-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={command === picked}
                className={command === picked ? 'active' : undefined}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(command)}
              >
                <span className="slash-name">/{command.name}</span>
                <span className="slash-description">{command.description}</span>
              </button>
            ))}
          </div>
        ) : null}
        {pickedTag ? (
          <div className="slash-suggestions mention-suggestions" id={`${fieldId}-list`} role="listbox" aria-label={mentions ? t('Members') : t('Mention a Agent')}>
            {tagged.map((choice, i) => (
              <button
                key={`${choice.tag}-${i}`}
                id={`${fieldId}-choice-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={choice === pickedTag}
                className={choice === pickedTag ? 'active' : undefined}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pickMention(choice)}
              >
                <span className="slash-name">@{choice.tag}</span>
                <span className="slash-description">{choice.title}</span>
              </button>
            ))}
          </div>
        ) : null}
        {showsSlashNote ? <div className="composer-notice" role="note">{slashNote}</div> : null}
        {quoteAnnouncement ? (
          <span key={quoteAnnouncement.id} className="sr-only" role="status" aria-live="polite">
            {quoteAnnouncement.text}
          </span>
        ) : null}
        {quotes.length && editingQuote !== null && quotes[editingQuote] ? (
          <QuoteEditor
            key={editingQuote}
            n={editingQuote + 1}
            quote={quotes[editingQuote]}
            onComment={comment => setQuotes(current => current.map((q, i) => (i === editingQuote ? { ...q, comment } : q)))}
            onRemove={() => {
              setQuotes(current => current.filter((_, i) => i !== editingQuote))
              setEditingQuote(null)
              area.current?.focus()
            }}
            onDone={() => {
              setEditingQuote(null)
              area.current?.focus()
            }}
            canSend={canSend}
            onSend={() => {
              if (!send(plainMode)) return
              setEditingQuote(null)
              area.current?.focus()
            }}
          />
        ) : null}
        {quotes.length && !manyQuotes ? (
          <div className="reply-chip" title={quotes[0]!.text}>
            <span className="reply-chip-body">
              <span className="reply-chip-name">{t('Replying to {name}', { name: quotes[0]!.author })}</span>
              <span className="reply-chip-text">{excerpt(quotes[0]!.text)}</span>
            </span>
            <button className="staged-remove" aria-label={t('Remove the reply')} onClick={() => setQuotes([])}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {quotes.length && manyQuotes ? (
          <div className="quote-chips" role="list" aria-label={t('Quotes')}>
            {quotes.map((q, i) => (
              <div key={`${i}-${q.source ?? ''}-${q.text.length}`} role="listitem" className={`reply-chip quote-chip${editingQuote === i ? ' editing' : ''}`} title={quoteTitle(q)}>
                <button
                  className="quote-chip-open"
                  aria-label={t('Quote {n}: add or change its comment', { n: i + 1 })}
                  aria-expanded={editingQuote === i}
                  onClick={() => setEditingQuote(editingQuote === i ? null : i)}
                >
                  <span className="quote-number" aria-hidden="true">{i + 1}</span>
                  <span className="reply-chip-body">
                    <span className="reply-chip-text">{excerpt(q.text, 80)}</span>
                    {q.comment?.trim() ? <span className="quote-chip-comment">{excerpt(q.comment, 60)}</span> : null}
                  </span>
                </button>
                <button
                  className="staged-remove"
                  aria-label={t('Remove quote {n}', { n: i + 1 })}
                  onClick={() => {
                    setQuotes(current => current.filter((_, at) => at !== i))
                    setEditingQuote(null)
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {offeredClips.map(clip =>
          dictationClips.isMinimized(clip.id) ? (
            <div key={clip.id} className="composer-notice dictation-clip minimized" role="status">
              <button
                className="dictation-clip-expand"
                title={t('Shows the whole notice.')}
                aria-label={t("Your {duration} dictation wasn't transcribed. Its recording is saved.", { duration: durationLabel(clip.duration) })}
                onClick={() => dictationClips.setMinimized(clip.id, false)}
              >
                {t('Dictation saved · {duration}', { duration: durationLabel(clip.duration) })}
              </button>
              <button className="secondary" disabled={uploading.size > 0 || transcribing} onClick={() => void deliver(clip, false)}>
                {t('Retry')}
              </button>
            </div>
          ) : (
          <div key={clip.id} className="composer-notice dictation-clip" role="status">
            <span>{t("Your {duration} dictation wasn't transcribed. Its recording is saved.", { duration: durationLabel(clip.duration) })}</span>
            <button className="secondary" disabled={uploading.size > 0 || transcribing} onClick={() => void deliver(clip, false)}>
              {t('Retry')}
            </button>
            <button
              className="staged-remove"
              aria-label={t('Delete')}
              title={t('Delete')}
              onClick={async () => {
                if (await ask(t("Delete this recording? Its words haven't been transcribed."))) void dictationClips.release(clip.id)
              }}
            >
              <Icon name="close" />
            </button>
            <button
              className="staged-remove"
              aria-label={t('Minimize')}
              title={t('Keeps the recording and Retry on one short line.')}
              onClick={() => dictationClips.setMinimized(clip.id, true)}
            >
              <Icon name="chevronDown" />
            </button>
          </div>
          )
        )}
        {compressing ? (
          <div className="composer-notice composer-compressing" role="status">
            <Spinner />
            <span>{t('Compressing…')}</span>
          </div>
        ) : null}
        {notice ? (
          <div className="composer-notice" role="alert">
            {notice}
          </div>
        ) : null}
        {pausesGoal ? (
          <div className="composer-notice dictation-clip" role="status">
            <span>{t('Sent now, this message can pause the goal. Queue it to keep the goal going.')}</span>
            <button
              className="secondary"
              onClick={() => {
                area.current?.focus()
                send('queue')
              }}
            >
              {t('Queue')}
            </button>
          </div>
        ) : null}
        {correctionOffer.length ? (
          <div className="composer-notice dictation-clip" role="status">
            <span>
              <strong>{t('Remember for dictation?')}</strong> {correctionOffer.map(pair => `${pair.heard} → ${pair.written}`).join(', ')}
            </span>
            <button
              className="secondary"
              onClick={() => {
                for (const pair of correctionOffer) void learnCorrection(pair, host || null)
                setCorrectionOffer([])
              }}
            >
              {t('Remember')}
            </button>
            <button className="staged-remove" aria-label={t('Not now')} title={t('Not now')} onClick={() => setCorrectionOffer([])}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        <PluginComposerSlot slot="top" />
        <label className="sr-only" htmlFor={fieldId}>
          {t('Message')}
        </label>
        {recorder.recording || transcribing ? (
          <div className="voice-strip" role="status">
            {transcribing ? (
              <>
                <span className="voice-busy">
                  <Spinner />
                  {t('Transcribing')}
                </span>
                {liveWords ? <span className="voice-live">{liveTail(liveWords)}</span> : null}
                {waitingOn.current ? (
                  <button
                    className="secondary"
                    onClick={() => {
                      // Its recording stays for Retry; words that come later still reach this draft.
                      waitingOn.current = null
                      setTranscribing(false)
                    }}
                  >
                    {t('Cancel')}
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <span className="voice-dot" />
                <span className="voice-time">{durationLabel(recorder.elapsed)}</span>
                <span className="voice-meter" role="img" aria-label={t('Microphone input level')}>
                  <span ref={meter} />
                </span>
                {liveWords ? <span className="voice-live">{liveTail(liveWords)}</span> : null}
                <button className="secondary" onClick={recorder.cancel}>
                  {t('Cancel')}
                </button>
                <button className="secondary" onClick={() => void dictate()} title={t('Type out what you said')}>
                  {t('Dictate')}
                </button>
                {canAttach ? (
                  <button className="primary" onClick={() => void sendVoice()} title={voiceSendKey(onMac())}>
                    {t('Send voice message')}
                  </button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        <textarea
          id={fieldId}
          ref={area}
          dir="auto"
          rows={1}
          value={text}
          placeholder={placeholder}
          // The suggestions' keys stay in the field, so it names the choice they're on: a screen reader says it.
          aria-autocomplete="list"
          aria-controls={choiceAt < 0 ? undefined : `${fieldId}-list`}
          aria-activedescendant={choiceAt < 0 ? undefined : `${fieldId}-choice-${choiceAt}`}
          onChange={e => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
          }}
          onSelect={e => setCaret(e.currentTarget.selectionStart)}
          onFocus={() => surfaceRef.current && noteComposerFocus(surfaceRef.current)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="composer-row" ref={row}>
          {canAttach ? (
            <>
              <button className="attach" aria-label={t('Attach')} title={t('Attach')} disabled={disabled} onClick={() => picker.current?.click()}>
                <Icon name="paperclip" />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-label={t('Attach')}
                onChange={e => {
                  void stage(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
              {screenshot ? (
                <button
                  className="attach"
                  aria-label={t('Ask Hermes About Screen')}
                  title={t('Ask Hermes About Screen')}
                  disabled={disabled || screenshot.capturing}
                  onClick={screenshot.take}
                >
                  {screenshot.capturing ? <Spinner /> : <Icon name="image" />}
                </button>
              ) : (
                <ScreenshotButton className="attach" disabled={disabled} onStart={screenshotForDraft} onFailed={setNotice} />
              )}
            </>
          ) : null}
          <PluginAttachButtons
            disabled={disabled}
            onInsert={words => {
              // An entry may answer after a wait: its words join the draft as it is by then, and only in the chat it was
              // clicked from.
              const now = held.current
              if (!now.mounted || now.storeKey !== followKey(storeKey)) return
              fill(now.text && !/\s$/.test(now.text) ? `${now.text} ${words}` : now.text + words)
            }}
          />
          <PluginComposerSlot slot="leading" />
          {mentionBots?.length ? (
            <span className="message-more composer-mention">
              <button
                className="attach mention-button"
                aria-label={t('Mention a Agent')}
                title={t('Mention a Agent')}
                aria-haspopup="menu"
                aria-expanded={mentionMenu}
                disabled={disabled}
                onClick={e => {
                  e.stopPropagation()
                  setMentionMenu(open => !open)
                }}
              >
                @
              </button>
              {mentionMenu ? (
                <div className="host-menu message-menu mention-menu" role="menu" aria-label={t('Mention a Agent')}>
                  {/* One line per bot, its name ending in "…" when long; the @handle in its tooltip, both read aloud (desktop#1156). */}
                  {mentionBots.map(bot => (
                    <button key={bot.name} role="menuitem" title={`@${mentionTag(bot)}`} aria-label={`${bot.title}, @${mentionTag(bot)}`} onClick={() => mentionBot(bot)}>
                      <span className="mention-menu-name">{bot.title}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </span>
          ) : null}
          {voice ? (
            <button
              className="attach"
              aria-label={t('Record')}
              title={t('Record: dictate, or send a voice message')}
              data-tip-keys={glyphs('record', onMac())}
              disabled={disabled || recorder.recording || transcribing}
              onClick={() => {
                setNotice(null)
                recorder.clearError()
                void startRecording()
              }}
            >
              <Icon name="mic" />
            </button>
          ) : null}
          {onModel ? (
            <button className={`chip chip-button model-chip${off ? ' yolo' : ''}`} title={modelTitle} aria-haspopup="dialog" disabled={disabled} onClick={onModel}>
              {modelChipBody}
            </button>
          ) : model ? (
            <span className={`chip model-chip${off ? ' yolo' : ''}`} title={modelTitle}>
              {modelChipBody}
            </span>
          ) : null}
          {onContext ? (
            <button
              className="chip chip-button context-chip"
              title={[t('Context: {percent}% full', { percent: contextPercent }), planAlert?.text].filter(Boolean).join('\n')}
              aria-label={[t('Context: {percent}% full', { percent: contextPercent }), planAlert?.text].filter(Boolean).join('. ')}
              aria-haspopup="dialog"
              disabled={disabled}
              onClick={onContext}
            >
              <span className="context-ring-wrap">
                <ContextRing percent={context?.percent ?? 0} />
                {planAlert ? <span className={`plan-dot ${planAlert.tone}`} /> : null}
              </span>
              {contextPercent}%
            </button>
          ) : null}
          {promptCacheShown ? <PromptCacheChip warmUntil={promptCache} /> : null}
          {speed ? (
            <span
              className={`chip reply-speed-chip${speed.stale ? ' stale' : ''}`}
              title={replySpeedSpoken(speed.rate)}
              aria-label={replySpeedSpoken(speed.rate)}
            >
              <Icon name="bolt" />
              <span className="chip-words">{replySpeedLabel(speed.rate)}</span>
            </span>
          ) : null}
          {project ? (
            <button
              className="chip chip-button project-chip"
              title={[`${t('Project')}: ${project.label}`, cwd ? t('Working folder: {folder}', { folder: cwd }) : null].filter(Boolean).join('\n')}
              aria-label={`${t('Project')}: ${project.label}`}
              aria-haspopup="menu"
              aria-expanded={project.open}
              disabled={disabled}
              onClick={e => {
                // The window's click closes the menu; this one opens it.
                e.stopPropagation()
                project.onPick(e.currentTarget.getBoundingClientRect())
              }}
            >
              <Icon name="folder" />
              <span className="chip-words">{project.label} ▾</span>
            </button>
          ) : cwd ? (
            <span className="chip folder-chip" title={t('Working folder: {folder}', { folder: cwd })} aria-label={t('Working folder: {folder}', { folder: cwd })}>
              <Icon name="folder" />
              <span className="chip-words">{folderName(cwd)}</span>
            </span>
          ) : null}
          {(model || onModel) || onContext || (promptCacheShown && promptCache !== undefined) || speed || project || cwd ? (
            <span className="composer-more">
              <button
                className="chip chip-button composer-more-chip"
                aria-label={planAlert ? `${t('More')}. ${planAlert.text}` : t('More')}
                title={planAlert ? `${t('More')}\n${planAlert.text}` : t('More')}
                aria-haspopup="menu"
                aria-expanded={moreMenu}
                onClick={e => {
                  e.stopPropagation()
                  setMoreMenu(open => !open)
                }}
              >
                …
                {/* The ring folds into this chip at the last fold, so its dot does too (hermes-conduit issue 3847). */}
                {planAlert && onContext ? <span className={`plan-dot ${planAlert.tone}`} /> : null}
              </button>
              {moreMenu && allFolded ? (
                <div className="host-menu message-menu composer-more-menu" role="menu" aria-label={t('More')}>
                  {model || onModel ? (
                    <button
                      role="menuitem"
                      disabled={disabled || !onModel}
                      onClick={() => {
                        setMoreMenu(false)
                        onModel?.()
                      }}
                    >
                      <span className="composer-more-label">{t('Model')}</span>
                      <span className="composer-more-value">{[model || t('Model'), model ? effort : ''].filter(Boolean).join(' · ')}</span>
                    </button>
                  ) : null}
                  {onContext ? (
                    <button
                      role="menuitem"
                      disabled={disabled}
                      onClick={() => {
                        setMoreMenu(false)
                        onContext()
                      }}
                    >
                      <span className="composer-more-label">{t('Context')}</span>
                      <span className="composer-more-value">{contextPercent}%</span>
                      {planAlert ? <span className={`composer-more-value provider-header-quota ${planAlert.tone}`}>{planAlert.text}</span> : null}
                    </button>
                  ) : null}
                  {promptCacheShown ? <PromptCacheMenuRow warmUntil={promptCache} /> : null}
                  {speed ? (
                    <button role="menuitem" disabled title={replySpeedSpoken(speed.rate)}>
                      <span className="composer-more-label">{t('Reply speed')}</span>
                      <span className="composer-more-value">{replySpeedLabel(speed.rate)}</span>
                    </button>
                  ) : null}
                  {project ? (
                    <button
                      role="menuitem"
                      aria-haspopup="menu"
                      disabled={disabled}
                      onClick={e => {
                        // The window's click would close the project's menu as it opens, as on its chip.
                        e.stopPropagation()
                        setMoreMenu(false)
                        const chip = row.current?.querySelector('.composer-more-chip')
                        project.onPick((chip ?? e.currentTarget).getBoundingClientRect())
                      }}
                    >
                      <span className="composer-more-label">{t('Project')}</span>
                      <span className="composer-more-value">{project.label}</span>
                    </button>
                  ) : cwd ? (
                    <button role="menuitem" disabled title={t('Working folder: {folder}', { folder: cwd })}>
                      <span className="composer-more-label">{t('Project')}</span>
                      <span className="composer-more-value">{folderName(cwd)}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </span>
          ) : null}
          <PluginComposerSlot slot="actions" />
          <span className="hint">{hint}</span>
          {running && !hasContent && !dictating ? (
            <button className="send stop" aria-label={t('Stop')} title={t('Stop')} data-tip-keys={stopKeys(onMac()).join(' ')} onClick={onStop}>
              <Icon name="stop" />
            </button>
          ) : (
            <span className="composer-send-wrap">
              <button
                ref={sendButton}
                className="send"
                aria-label={t('Send')}
                title={!busyOffered ? t('Send') : hasFiles ? t('Send. Hold to queue or interrupt') : t('Send. Hold to steer, queue or interrupt')}
                aria-haspopup={busyOffered ? 'menu' : undefined}
                aria-expanded={busyOffered ? busyMenu : undefined}
                data-tip-keys={sendKeys(onMac(), enterSends).join(' ')}
                disabled={!canSend}
                onClick={e => {
                  if (heldOpen.current) {
                    heldOpen.current = false
                    e.preventDefault()
                    e.stopPropagation()
                    return
                  }
                  send()
                }}
                onPointerDown={e => {
                  heldOpen.current = false
                  if (!busyOffered || !canSend || e.button !== 0) return
                  clearHold()
                  holdTimer.current = setTimeout(() => {
                    holdTimer.current = null
                    if (!busyOfferedRef.current) return
                    heldOpen.current = true
                    setBusyMenu(true)
                  }, BUSY_HOLD_MS)
                }}
                // The release's own click follows the pointerup at once; after that (or when the pointer left, so no click comes) a held-open mark must not eat a later click or Enter.
                onPointerUp={() => {
                  clearHold()
                  setTimeout(() => (heldOpen.current = false), 0)
                }}
                onPointerLeave={clearHold}
                onPointerCancel={() => {
                  clearHold()
                  heldOpen.current = false
                }}
                onContextMenu={e => {
                  if (!busyOffered || !canSend) return
                  e.preventDefault()
                  setBusyMenu(true)
                }}
                onKeyDown={e => {
                  if (!busyOffered || !canSend || e.key !== 'ArrowUp') return
                  e.preventDefault()
                  setBusyMenu(true)
                }}
              >
                <Icon name="send" style={{ strokeWidth: 2.2 }} />
              </button>
              {busyMenu && busyOffered ? (
                <div
                  ref={busyMenuRef}
                  className="host-menu message-menu composer-busy-menu"
                  role="menu"
                  aria-label={t('During a response')}
                  onClick={e => e.stopPropagation()}
                  // A press on the menu's edge would take focus off the choices, and that closes it.
                  onMouseDown={e => e.preventDefault()}
                  onBlur={e => {
                    if (!e.currentTarget.contains(e.relatedTarget)) setBusyMenu(false)
                  }}
                  onKeyDown={e => {
                    // Focus goes to Send first and the key is left alone, so Tab moves on from the button.
                    if (e.key === 'Tab') return sendButton.current?.focus()
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home' && e.key !== 'End') return
                    e.preventDefault()
                    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
                    const at = items.indexOf(document.activeElement as HTMLButtonElement)
                    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : at + (e.key === 'ArrowDown' ? 1 : items.length - 1)
                    items[to % items.length]?.focus()
                  }}
                >
                  {busyModes.map(mode => (
                    <button
                      key={mode}
                      role="menuitem"
                      onClick={() => pickBusy(mode)}
                      // Held, slid onto a choice and let go: that picks it (the release's click would land on the common ancestor).
                      onPointerUp={() => heldOpen.current && pickBusy(mode)}
                    >
                      {busyModeName(mode)}
                      {canPauseGoal(mode) ? <small> {t('Can pause the goal')}</small> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </span>
          )}
        </div>
        <PluginComposerSlot slot="bottom" />
      </div>
      <PluginComposerSlot slot="underside" />
    </div>
  )
}

/**
 * Hermes' live/cold pill (hermes-agent#161103): live, with the time left, while the next message would reuse the
 * cached prompt; cold once it wouldn't. Absent while the window is unknown.
 */
export function PromptCacheChip({ warmUntil }: { warmUntil?: number }) {
  const { live, timeLeft } = usePromptCacheState(warmUntil)
  if (live === undefined || warmUntil === undefined) return null
  const title = promptCacheChipTitle(live, warmUntil)
  return (
    <span className={`chip prompt-cache-chip ${live ? 'live' : 'cold'}`} title={title} aria-label={title}>
      <Icon name={live ? 'flame' : 'snowflake'} />
      <span className="chip-words">{promptCacheChipLabel(live, timeLeft ?? '')}</span>
    </span>
  )
}

/** Cache's row in the message box's "…" menu: what its chip says, nothing to open (desktop#1156). */
function PromptCacheMenuRow({ warmUntil }: { warmUntil?: number }) {
  const { live, timeLeft } = usePromptCacheState(warmUntil)
  if (live === undefined || warmUntil === undefined) return null
  return (
    <button role="menuitem" disabled title={promptCacheChipTitle(live, warmUntil)}>
      <span className="composer-more-label">{t('Prompt cache')}</span>
      <span className="composer-more-value">{promptCacheChipLabel(live, timeLeft ?? '')}</span>
    </button>
  )
}

/** The window's fullness as a small ring, amber, then orange past 80%. */
export function ContextRing({ percent, size = 14 }: { percent: number; size?: number }) {
  const radius = (size - 3) / 2
  const length = 2 * Math.PI * radius
  const shown = Math.min(100, Math.max(0, percent))
  return (
    <svg className={`context-ring${shown >= 80 ? ' full' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={radius} className="track" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        className="fill"
        strokeDasharray={`${(shown / 100) * length} ${length}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  )
}

/**
 * The suggestions inside the top of the composer, after the phone's PredictiveRow: a paused draft's next words (blue,
 * they add to the draft), then whole messages, best first, each on its own line with its Alt (Option) key. Click sends,
 * right-click (or Alt-click) puts a message in the draft to edit first. The list grows in and folds away over 180 ms,
 * so the composer never jumps; while it folds it keeps showing what it showed.
 */
function SuggestionTray({ items, onPick }: { items: SuggestionItem[] | null; onPick: (item: SuggestionItem, edit?: boolean) => void }) {
  const last = useRef(items)
  if (items) last.current = items
  const shown = items ?? last.current ?? []
  const open = !!items?.length
  const mac = onMac()
  return (
    <div className={`suggestion-tray${open ? ' open' : ''}`} aria-hidden={open ? undefined : true} inert={!open}>
      <div className="suggestion-tray-inner">
        <div className="suggestion-list" role="group" aria-label={t('Suggestions')}>
          {shown.map((item, index) => (
            <button
              key={`${item.kind}:${item.text}`}
              className={`suggestion${item.kind === 'next' ? ' continuation' : ''}`}
              title={item.kind === 'next' ? t('Add to your message') : t('Click to send. Right-click or Alt-click to edit it first.')}
              tabIndex={open ? undefined : -1}
              onClick={e => onPick(item, item.kind === 'reply' && e.altKey)}
              onContextMenu={e => {
                if (item.kind === 'next') return
                e.preventDefault()
                onPick(item, true)
              }}
            >
              {index < 9 ? <kbd className="suggestion-key">{mac ? `⌥${index + 1}` : `Alt+${index + 1}`}</kbd> : null}
              <span className="suggestion-text">{item.kind === 'next' ? `…${item.text.trim()}` : item.text}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * A quote's comment, opened from its chip or its mark in the transcript (issue 1672): the whole quote to read, the
 * comment to write under it, and Remove. Enter or Escape closes it, Shift Enter adds a line, ⌘/Ctrl Enter sends right
 * away, and the comment is kept as it's typed.
 */
function QuoteEditor({ n, quote, onComment, onRemove, onDone, canSend, onSend }: { n: number; quote: ReplyReference; onComment: (comment: string) => void; onRemove: () => void; onDone: () => void; canSend?: boolean; onSend?: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = field.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  return (
    <div className="quote-editor" role="group" aria-label={t('Quote {n}', { n })}>
      <div className="quote-editor-head">
        <span className="quote-number" aria-hidden="true">{n}</span>
        <span className="reply-chip-name">{t('Replying to {name}', { name: quote.author })}</span>
      </div>
      <blockquote className="quote-editor-text">{quote.text}</blockquote>
      <textarea
        ref={field}
        className="quote-editor-comment"
        rows={2}
        value={quote.comment ?? ''}
        placeholder={t('Add a comment (optional)')}
        aria-label={t('Comment on quote {n}', { n })}
        onChange={e => onComment(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSend && canSend) {
            e.preventDefault()
            e.stopPropagation()
            onSend()
            return
          }
          if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
            e.preventDefault()
            e.stopPropagation()
            onDone()
          }
        }}
      />
      <div className="quote-editor-actions">
        <button className="link-button" onClick={onRemove}>{t('Remove')}</button>
        <button className="secondary" onClick={onDone}>{t('Done')}</button>
        {onSend ? <button className="primary" disabled={!canSend} onClick={onSend}>{t('Send')}</button> : null}
      </div>
    </div>
  )
}
