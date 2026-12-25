import { createContext, isValidElement, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { looksLikePath, replyFilePath, replyPicturePath } from '../state/workspace'
import type { FileLinkActions } from '../state/linkOpener'
import { faviconFailed, faviconUrl, fileType } from '../state/linkMarks'
import { remarkDesktopCards } from '../state/desktopCards'
import { remarkHtmlTags, withFoldsApart } from '../state/htmlInReplies'
import { replySyntaxPlugins } from '../state/replyMarkdown'
import { markdownBlocks } from '../state/markdownBlocks'
import { withMathMarked } from '../state/replyMath'
import { rememberSvgBlockView, svgBlockView, svgPicture } from '../state/svgReply'
import { rehypeTextDirection } from '../state/textDirection'
import { DesktopCard } from './DesktopCard'
import { PluginDirective } from './PluginDirective'
import { pulseAddedText } from '../state/pulseAdded'
import { isMermaidClass, MermaidDiagram } from './MermaidDiagram'
import { PictureImage, PictureMosaic, pictureFrom } from './Picture'
import { Icon } from './icons'
import { SESSION_LINK, sessionInLink } from '../state/workLinks'
import { pagedPictureAddress } from '../state/chatPictures'
import { WorkLinks } from './WorkLinkCard'
import { isAppLink } from '@shared/appLinks'
import { locale, t } from '@shared/i18n'

// A single newline is a line break, as replies are written for chat, not for a page.
// The few tags that read as text draw (htmlInReplies); any other HTML stays text.
// Only ~~two tildes~~ strike text: a lone ~ is a range or "about" (10~20분, ~¥500), as in
// Hermes Desktop and on the phone (issue 825).
// Math reads as on the phone (issue 3572): withMathMarked writes each formula as `$$…$$`, so
// single dollars are off and a price never opens one. KaTeX draws it; a formula it can't
// read shows its source.
const plugins: Options['remarkPlugins'] = [...replySyntaxPlugins, remarkDesktopCards, remarkHtmlTags]
// Each block reads right to left or left to right from its first letter (textDirection, desktop #943).
const rehypePlugins: Options['rehypePlugins'] = [
  [rehypeKatex, { throwOnError: false, errorColor: 'inherit', strict: 'ignore' }],
  rehypeTextDirection
]

/** Opens a file path a reply names in inline code, in the Folder, and its right-click menu; null where there's no folder. */
export const FileLinks = createContext<FileLinkActions | null>(null)

/** A file's type beside its name (issue 455): its extension in capitals, the type's name on hover. */
function FileType({ path }: { path: string }) {
  const type = fileType(path)
  return type ? (
    <span className="file-type" title={type.name} aria-hidden="true">
      {type.label}
    </span>
  ) : null
}

/** Drops sentence punctuation and unbalanced closing parentheses a code span carries after its address. */
function trimTrailingPunctuation(text: string): string {
  // Parentheses closed beyond the ones opened, counted once.
  let unopened = (text.match(/\)/g) ?? []).length - (text.match(/\(/g) ?? []).length
  let end = text.length
  while (end > 0) {
    const last = text[end - 1]!
    if (last === ')') {
      if (unopened <= 0) break
      unopened -= 1
    } else if (!'.,;:!?。！？…，、；：'.includes(last)) break
    end -= 1
  }
  return text.slice(0, end)
}

/** A web address in inline code (`http://…`, `https://…`): what a click opens like any other link. */
export function codeWebAddress(code: string): string | null {
  const text = code.trim()
  // A blank to fill in (`/users/{id}`, `/<path>`, `/$RESOURCE`, `/:id`) makes it an example, not an address, as on the
  // phone. A lowercase `$filter` is a real address's.
  if (!/^https?:\/\/[^\s<>{}]+$/i.test(text) || /\$[A-Z_]|\/:[A-Za-z]/.test(text)) return null
  // A sentence's closing punctuation inside the code (`http://localhost:3000.`) is not the address.
  const address = trimTrailingPunctuation(text)
  if (!address) return null
  try {
    return new URL(address).hostname ? address : null
  } catch {
    return null
  }
}

/** Inline code: a link when it names a file and there's a Folder to open it in, or a web address; a file's name carries its type. */
function Code({ className, children }: { className?: string; children?: ReactNode }) {
  const links = useContext(FileLinks)
  // Set inside a link (ReplyLink, ChatLink): a code span there stays code, never a second link inside the first.
  const inLink = useContext(InLink)
  const text = typeof children === 'string' ? children : Array.isArray(children) && children.every(c => typeof c === 'string') ? children.join('') : null
  // A block's code ends with its newline, and carries its language.
  const inline = !!text && !className && !text.includes('\n')
  const path = inline && looksLikePath(text) ? text : null
  const web = inline && !path && inLink === false ? codeWebAddress(text) : null
  if (web) {
    return (
      <a className="code-link" href={web} target="_blank" rel="noreferrer">
        <code>{children}</code>
      </a>
    )
  }
  if (links && path) {
    return (
      <code
        className="file-link"
        role="link"
        tabIndex={0}
        title={path}
        onClick={() => links.open(path)}
        onContextMenu={e => {
          // Show in Folder, Show in Finder or Explorer when Hermes is this computer, Copy Path (desktop issue 686).
          e.preventDefault()
          e.stopPropagation()
          links.menu(path)
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') links.open(path)
          else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault()
            const box = e.currentTarget.getBoundingClientRect()
            links.menu(path, { x: box.left, y: box.bottom })
          }
        }}
      >
        <FileType path={path} />
        {path}
      </code>
    )
  }
  if (path) {
    return (
      <code className={className}>
        <FileType path={path} />
        {children}
      </code>
    )
  }
  return <code className={className}>{children}</code>
}

/** A site's own icon before a link to it (issue 455); nothing where it has none, or can't be asked. */
function Favicon({ href }: { href?: string }) {
  const [failed, setFailed] = useState(false)
  const src = failed ? null : faviconUrl(href)
  return src ? (
    <img
      className="link-favicon"
      src={src}
      alt=""
      width={14}
      height={14}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        faviconFailed(href)
        setFailed(true)
      }}
    />
  ) : null
}

/** The text inside a node, as a code block's children hold it. */
export function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(plainText).join('')
  if (isValidElement(node)) return plainText((node.props as { children?: ReactNode }).children)
  return ''
}

/** What a code block's Copy takes: its code as written, without the newline a fence's code ends with. */
export function codeToCopy(children: ReactNode): string {
  return plainText(children).replace(/\n$/, '')
}

/** A code block with a Copy button that is always shown, so a draft or a command can be taken in one tap. */
function Pre({ children }: { children?: ReactNode }) {
  // Read on each draw: `children` is a new node every time, so a memo on it never held.
  const code = codeToCopy(children)
  // The code copied (or the code whose copy failed), and a count, so a second
  // click restarts the 1.5 s note rather than ending the first one's. The note
  // shows only while the block still holds that code: a surface that swaps one
  // text for another in place reuses this block, and its new code hasn't been
  // copied.
  const [copied, setCopied] = useState<{ code: string; n: number; failed?: true } | null>(null)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  // A write that lands after the block has gone changes nothing.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const noted = copied?.code === code ? copied : null
  const shown = !!noted && !noted.failed
  const failed = !!noted?.failed
  // An icon on screen, so the button doesn't compete with the code; its words are
  // for screen readers: the label, and "Copied" (or that it couldn't) announced
  // while the mark shows.
  return (
    <div className="code-block">
      <button
        type="button"
        className={shown ? 'code-copy copied' : failed ? 'code-copy failed' : 'code-copy'}
        aria-label={t('Copy')}
        title={failed ? t("Couldn't copy") : t('Copy')}
        onClick={() =>
          void navigator.clipboard.writeText(code).then(
            () => here.current && setCopied(c => ({ code, n: (c?.n ?? 0) + 1 })),
            () => here.current && setCopied(c => ({ code, n: (c?.n ?? 0) + 1, failed: true }))
          )
        }
      >
        <Icon name={shown ? 'check' : failed ? 'close' : 'copy'} />
      </button>
      <span className="sr-only" aria-live="polite">
        {shown ? t('Copied') : failed ? t("Couldn't copy") : ''}
      </span>
      <pre>{children}</pre>
    </div>
  )
}

/** The source of a fenced `svg` block, or null where a block holds any other code. */
function svgSource(children: ReactNode): string | null {
  const code = Array.isArray(children) && children.length === 1 ? children[0] : children
  if (!isValidElement(code)) return null
  const className = (code.props as { className?: string }).className
  return className?.split(' ').includes('language-svg') ? codeToCopy(code) : null
}

/** A fenced `svg` block drawn as a picture (issue 1169); its source one click away, and the block as code where the SVG isn't safe or won't draw. */
function SvgBlock({ url, title, code, children }: { url: string; title: string; code: string; children?: ReactNode }) {
  // Kept by the block's source: a streamed reply remounts its blocks when it settles.
  const [view, setView] = useState(() => svgBlockView(code))
  const show = (next: 'source' | 'broken' | undefined) => {
    rememberSvgBlockView(code, next)
    setView(next)
  }
  if (view) {
    return (
      <>
        <Pre>{children}</Pre>
        {view !== 'broken' && (
          <button type="button" className="svg-toggle" onClick={() => show(undefined)}>
            {t('Image')}
          </button>
        )}
      </>
    )
  }
  return (
    <div className="svg-block">
      <img src={url} alt={title || t('Image')} draggable={false} onError={() => show('broken')} />
      <button type="button" className="svg-toggle" onClick={() => show('source')}>
        {t('Show Source')}
      </button>
    </div>
  )
}

/** A reply's code block: an `svg` one as a picture where it is safe to draw, else code with Copy. */
function CodeOrSvg({ children }: { children?: ReactNode }) {
  const source = svgSource(children)
  const picture = source === null ? null : svgPicture(source)
  return picture ? (
    <SvgBlock key={source} url={picture.url} title={picture.title} code={source!}>
      {children}
    </SvgBlock>
  ) : (
    <Pre>{children}</Pre>
  )
}

/** A link to a chat (`conduit://session/…`): opens it in the chat's column, where there is one; plain words elsewhere. */
function ChatLink({ href, icons, children }: { href: string; icons: boolean; children?: ReactNode }) {
  const actions = useContext(WorkLinks)
  const session = sessionInLink(href)
  if (!actions || !session) return <span>{children}</span>
  return (
    <a
      href={href}
      className="chat-link"
      onClick={e => {
        e.preventDefault()
        actions.open(session.sessionId, session.profile)
      }}
    >
      <InLink.Provider value={icons ? 'icon' : 'picture'}>{children}</InLink.Provider>
    </a>
  )
}

/**
 * Set inside a link: a picture there is part of the link, so a click follows it. Beside the
 * link's words it's the link's icon, the text's height (issue 3485); a link that is only a
 * picture draws it as a reply's picture.
 */
const InLink = createContext<false | 'picture' | 'icon'>(false)

/** A hast node, as react-markdown hands it to a component. */
type HastNode = { type: string; tagName?: string; value?: string; properties?: { src?: unknown; alt?: unknown }; children?: HastNode[] }

/**
 * The pictures of a paragraph that holds only pictures, two or more (line breaks
 * and spaces between them allowed), to draw as one mosaic as a reply's `MEDIA:`
 * pictures are (desktop#1161); null for any other paragraph.
 */
export function paragraphPictures(node?: HastNode): { src: string; name: string }[] | null {
  const pictures: { src: string; name: string }[] = []
  for (const child of node?.children ?? []) {
    if (child.type === 'element' && child.tagName === 'img') {
      const src = child.properties?.src
      if (typeof src !== 'string' || !src || !urlTransform(src) || !pagedPictureAddress(src)) return null
      const alt = child.properties?.alt
      pictures.push({ src, name: typeof alt === 'string' && alt ? alt : t('Image') })
    } else if (child.type === 'element' && child.tagName === 'br') continue
    else if (child.type === 'text' && !(child.value ?? '').trim()) continue
    else return null
  }
  return pictures.length > 1 ? pictures : null
}

/**
 * Whether a link holds a picture that draws and words beside it, `[![T3](…/favicon.png) Open in T3](…)`.
 * A picture whose address is refused draws nothing, so the link keeps its site's icon.
 */
export function pictureBesideWords(node?: HastNode): boolean {
  let pictures = 0
  let words = ''
  const walk = (n: HastNode) => {
    const src = n.properties?.src
    if (n.type === 'element' && n.tagName === 'img') {
      if (typeof src === 'string' && src && urlTransform(src)) pictures++
    }
    else if (n.type === 'text') words += n.value ?? ''
    n.children?.forEach(walk)
  }
  node?.children?.forEach(walk)
  return pictures > 0 && words.trim() !== ''
}

/** A picture beside a link's words: in the line at the text's height, its alt text if it won't load. */
function LinkIcon({ src, name, title }: { src: string; name: string; title?: string }) {
  // The address that failed, so a new address at the same place gets its own try.
  const [failed, setFailed] = useState<string | null>(null)
  if (failed === src) return <>{name}</>
  return (
    <img
      className="link-icon"
      src={src}
      alt={name}
      title={title || name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  )
}

/** A Markdown picture: a reply's picture that opens larger, or inside a link the same picture as the link's (Eric 2026-11-27), or the link's icon beside its words (issue 3485). */
function MarkdownPicture({ src, name, title }: { src: string; name: string; title?: string }) {
  const inLink = useContext(InLink)
  if (inLink === 'icon') return <LinkIcon src={src} name={name} title={title} />
  return inLink ? (
    <span className="reply-picture linked-picture">
      <img src={src} alt={name} title={title || name} />
    </span>
  ) : (
    <PictureImage src={src} name={name} title={title} className="reply-picture" />
  )
}

/** A link in a reply: its workstream's chat, a file on the host opened as a path the reply names (issue 1809, #1814), or the web. */
function ReplyLink({ href, children, node }: { href?: string; children?: ReactNode; node?: HastNode }) {
  const links = useContext(FileLinks)
  // A link with its own icon beside its words (issue 3485) shows that, not its site's.
  const icons = pictureBesideWords(node)
  if (href?.startsWith(SESSION_LINK)) {
    return (
      <ChatLink href={href} icons={icons}>
        {children}
      </ChatLink>
    )
  }
  const path = replyFilePath(href)
  // A link naming a file on the host opens the Folder at it, as a path in code does, and never a browser looking
  // for it here (the phone's ruling, 2026-11-05); without a folder to open there is nothing to do with it.
  if (links && path) {
    return (
      <a
        href={href}
        className="file-link"
        title={path}
        onClick={e => {
          e.preventDefault()
          links.open(path)
        }}
        onContextMenu={e => {
          // Show in Folder, Show in Finder or Explorer when Hermes is this computer, Copy Path (desktop issue 686).
          e.preventDefault()
          e.stopPropagation()
          links.menu(path)
        }}
        onKeyDown={e => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault()
            const box = e.currentTarget.getBoundingClientRect()
            links.menu(path, { x: box.left, y: box.bottom })
          }
        }}
      >
        <InLink.Provider value={icons ? 'icon' : 'picture'}>{children}</InLink.Provider>
      </a>
    )
  }
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {icons ? null : <Favicon href={href} />}
      <InLink.Provider value={icons ? 'icon' : 'picture'}>{children}</InLink.Provider>
    </a>
  )
}

// Links to chats stay links, a file on the host keeps its address (`file:///…`), anything else as react-markdown allows it.
const urlTransform = (url: string) => (url.startsWith(SESSION_LINK) || replyFilePath(url) !== null ? url : defaultUrlTransform(url))
// A reply's phone and message links, and a link to another app (`obsidian://…`), which asks before it opens
// (desktop issue 2257): a link's address only, and never in an outside sender's text.
const replyUrlTransform = (url: string, key: string) => (key === 'href' && (/^(tel|sms):/i.test(url) || isAppLink(url)) ? url : urlTransform(url))

// Made once, so each element keeps its component across renders: a streaming
// reply redraws its last block, and a fresh renderer would remount its Copy button.
const components: Components = {
  a: ({ href, children, node }) => (
    <ReplyLink href={href} node={node as HastNode | undefined}>
      {children}
    </ReplyLink>
  ),
  // A paragraph of pictures alone, two or more, is one mosaic (desktop#1161).
  p: ({ node, children, ...props }) => {
    const pictures = paragraphPictures(node as HastNode | undefined)
    return pictures ? (
      <PictureMosaic className="reply-mosaic" pictures={pictures.map(picture => pictureFrom(picture.src, picture.name))} />
    ) : (
      <p {...props}>{children}</p>
    )
  },
  // A ```mermaid block draws as its diagram, its source shown until then or where it can't (desktop issue 1043);
  // a ```svg block draws as a picture where it can (CodeOrSvg, issue 1169).
  pre: ({ children }) =>
    isValidElement(children) && isMermaidClass((children.props as { className?: unknown }).className) ? (
      <MermaidDiagram source={codeToCopy(children)} fallback={<Pre>{children}</Pre>} />
    ) : (
      <CodeOrSvg>{children}</CodeOrSvg>
    ),
  code: ({ className, children }) => <Code className={className}>{children}</Code>,
  // A Markdown picture draws as a reply's picture: never wider than its column, a click opens it larger. One at a path
  // on the host has no bytes here to draw, so it reads as its alt text, and a link naming it opens the file (issue 1809).
  img: ({ src, alt, title }) =>
    typeof src === 'string' && src ? (
      replyPicturePath(src) ? (
        alt ? (
          <>{alt}</>
        ) : null
      ) : (
        <MarkdownPicture src={src} name={alt || t('Image')} title={title} />
      )
    ) : alt ? (
      <>{alt}</>
    ) : null,
  // A directive only Hermes Desktop draws: its card (remarkDesktopCards).
  ...({
    'desktop-card': ({ node }: { node?: { properties?: Record<string, unknown> } }) => {
      const p = node?.properties ?? {}
      const name = String(p.dataName ?? '')
      const source = String(p.dataSource ?? '')
      // A plugin that is on and claims the name draws it (PluginDirective); else the card.
      return <PluginDirective name={name} source={source} fallback={<DesktopCard name={name} source={source} id={String(p.dataId ?? '')} />} />
    },
    // Another shape Hermes Desktop reads as a directive: the claiming plugin draws it, else it is the text written.
    'plugin-directive': ({ node }: { node?: { properties?: Record<string, unknown> } }) => {
      const p = node?.properties ?? {}
      const source = String(p.dataSource ?? '')
      return <PluginDirective name={String(p.dataName ?? '')} source={source} fallback={source} />
    },
    // The plugin's line for something added to Pulse (pulseAdded.ts).
    'pulse-added': ({ node }: { node?: { properties?: Record<string, unknown> } }) => {
      const p = node?.properties ?? {}
      const error = String(p.dataError ?? '')
      const at = Number(p.dataAt) || undefined
      return (
        <span className={`pulse-added-line${error ? ' refused' : ''}`}>
          <Icon name="pulse" />
          {pulseAddedText(error ? { error } : { at }, Date.now(), locale())}
        </span>
      )
    }
  } as object)
}

// Text an outside sender wrote (an Inbox feed's report): no directive draws a card or runs a plugin, and
// nothing is fetched on open (no picture, no mosaic of them, no link's site icon), so a report can't tell
// its sender who read it or when. A picture's alt text stays, as a link to it when it's on the web.
const sentPlugins: Options['remarkPlugins'] = [...replySyntaxPlugins, remarkHtmlTags]
const sentLink = (href: string, children: ReactNode) => (
  <a href={href} target="_blank" rel="noreferrer">
    <InLink.Provider value="picture">{children}</InLink.Provider>
  </a>
)
const sentComponents: Components = {
  ...components,
  a: ({ href, children }) => (typeof href === 'string' && href ? sentLink(href, children) : <>{children}</>),
  p: ({ node: _node, children, ...props }) => <p {...props}>{children}</p>,
  img: ({ src, alt }) => {
    const name = alt || t('Image')
    return typeof src === 'string' && /^https?:\/\//i.test(src) ? sentLink(src, name) : alt ? <>{alt}</> : null
  }
}

/**
 * A reply's markdown. Its text tags draw (htmlInReplies), other raw HTML stays text; links open in the browser, links to chats in the app.
 * `sent`: an outside sender's text, drawn without directives or fetched pictures (above).
 */
export const Markdown = memo(function Markdown({ text, sent = false }: { text: string; sent?: boolean }) {
  return (
    <ReactMarkdown
      remarkPlugins={sent ? sentPlugins : plugins}
      rehypePlugins={rehypePlugins}
      urlTransform={sent ? urlTransform : replyUrlTransform}
      components={sent ? sentComponents : components}
    >
      {withMathMarked(withFoldsApart(text))}
    </ReactMarkdown>
  )
})

/** A streaming reply's markdown: each settled block drawn once and kept, the open last one parsed per change (markdownBlocks). */
export function StreamingMarkdown({ text, sent = false }: { text: string; sent?: boolean }) {
  const blocks = markdownBlocks(text)
  return (
    <>
      {blocks.map((block, i) => (
        <Markdown key={i} text={block} sent={sent} />
      ))}
    </>
  )
}
