/**
 * Every picture a chat draws, in the order it draws them (oldest first): a
 * message's attached pictures, a reply's `MEDIA:` pictures and its Markdown
 * pictures, a scheduled report's, one a tool step looked at. The picture viewer pages through them all,
 * as the phone's does (ChatImageGallery), whichever picture opened it
 * (desktop#1161, Eric 2026-12-03: "scroll through everything, ordered
 * chronologically"). Read when a picture is clicked, never while drawing.
 */
import type { TranscriptItem } from './transcript'
import { cronReportMediaTags, mediaKind, splitReply } from './media'
import { isWebPicture, lookFailed } from './lookedAt'
import { baseName } from './text'
import { replyMarkdown, type MarkdownNode } from './replyMarkdown'
import { t } from '../../../shared/i18n'

export type ChatPicture = { kind: 'here'; src: string; name: string } | { kind: 'host'; path: string; name: string }

/** Whether a Markdown picture's address opens in the viewer: a web address. A mosaic of a reply's pictures takes the same (Markdown.tsx). */
export function pagedPictureAddress(src: string): boolean {
  return /^https?:\/\//i.test(src)
}

// A link's own picture opens the link instead of the viewer, and code shows its text
// (a fence line quoted in a blockquote included). The parse knows both; a text scan did not.
const NOT_A_PICTURE = new Set(['link', 'linkReference', 'code', 'inlineCode'])

/**
 * One walk for both: the pictures the reply draws that could open larger, and the
 * link definitions, so `![alt][ref]` reads as the picture it draws. A definition's
 * first address is the one the transcript uses; a later duplicate is ignored, as
 * react-markdown's own definition map does.
 */
function collectPictures(node: MarkdownNode, pictures: MarkdownNode[], defined: Map<string, string>): void {
  if (NOT_A_PICTURE.has(node.type)) return
  if (node.type === 'definition') {
    if (node.identifier && node.url && !defined.has(node.identifier)) defined.set(node.identifier, node.url)
    return
  }
  if (node.type === 'image' || node.type === 'imageReference') {
    pictures.push(node)
    return
  }
  for (const child of node.children ?? []) collectPictures(child, pictures, defined)
}

/** The pictures a parsed reply draws that open larger, in drawing order. */
function drawnPictures(tree: MarkdownNode): ChatPicture[] {
  const found: MarkdownNode[] = []
  const defined = new Map<string, string>()
  collectPictures(tree, found, defined)
  const pictures: ChatPicture[] = []
  for (const node of found) {
    const address =
      node.type === 'image' ? node.url : node.identifier ? defined.get(node.identifier) : undefined
    if (address !== undefined && pagedPictureAddress(address))
      pictures.push({ kind: 'here', src: address, name: node.alt?.trim() || t('Image') })
  }
  return pictures
}

/**
 * The Markdown pictures a reply draws as pictures that open larger: web
 * addresses, outside code, and not inside a link, where a picture is the
 * link's own (or its icon beside its words) and opens the link instead.
 */
export function markdownPictures(text: string): ChatPicture[] {
  if (!text.includes('![')) return []
  return drawnPictures(replyMarkdown(text))
}

/** A reply's pictures in the order its blocks draw them. */
export function replyPictures(text: string): ChatPicture[] {
  const pictures: ChatPicture[] = []
  for (const block of splitReply(text)) {
    if (block.kind === 'markdown') pictures.push(...markdownPictures(block.text))
    else if (block.kind === 'media' && mediaKind(block.path) === 'image')
      pictures.push({ kind: 'host', path: block.path, name: block.alt || baseName(block.path) })
  }
  return pictures
}

export function chatPictures(items: readonly TranscriptItem[]): ChatPicture[] {
  const pictures: ChatPicture[] = []
  for (const item of items) {
    if (item.kind === 'user') {
      for (const a of item.attachments ?? []) {
        if (a.kind !== 'image') continue
        pictures.push(a.preview ? { kind: 'here', src: a.preview, name: baseName(a.value) } : { kind: 'host', path: a.value, name: baseName(a.value) })
      }
    } else if (item.kind === 'assistant' && !item.commentaryOf) pictures.push(...replyPictures(item.text))
    else if (item.kind === 'cron') pictures.push(...replyPictures(cronReportMediaTags(item.report)))
    else if (item.kind === 'tool' && item.picture && !isWebPicture(item.picture) && !lookFailed(item.result))
      pictures.push({ kind: 'host', path: item.picture, name: baseName(item.picture) })
    else if (item.kind === 'handoff') pictures.push(...replyPictures(cronReportMediaTags(item.body)))
    else if (item.kind === 'result') pictures.push(...replyPictures(item.body))
  }
  return pictures
}
