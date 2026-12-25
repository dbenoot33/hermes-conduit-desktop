import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'

let Markdown: (props: { text: string; sent?: boolean }) => unknown
let codeWebAddress: (code: string) => string | null
beforeAll(async () => {
  const path = '../src/renderer/src/components/Markdown'
  ;({ Markdown, codeWebAddress } = (await import(/* @vite-ignore */ path)) as { Markdown: typeof Markdown; codeWebAddress: typeof codeWebAddress })
})

const draw = (text: string, sent = false) => renderToStaticMarkup(createElement(Markdown as never, { text, sent }))
const anchors = (html: string) => html.match(/<a\b/g)?.length ?? 0

// Issue 2375: Hermes writes a local app's address in inline code, and the click did nothing.
describe('a web address in inline code', () => {
  it('draws as a link that opens like any other link in the reply', () => {
    const html = draw('O CS Pulse está rodando em `http://localhost:3000`. O servidor respondeu 200.')
    expect(html).toContain('<a class="code-link" href="http://localhost:3000" target="_blank" rel="noreferrer"><code>http://localhost:3000</code></a>')
    expect(html).not.toContain('link-favicon')
  })

  it('draws an https address with its path and query as the same link', () => {
    const html = draw('Docs: `https://example.com/docs?a=1#top`')
    expect(html).toContain('<a class="code-link" href="https://example.com/docs?a=1#top" target="_blank" rel="noreferrer"><code>https://example.com/docs?a=1#top</code></a>')
  })

  it('keeps code that is not a web address as code', () => {
    for (const code of ['pnpm build', 'owner/repo', 'http://', 'see http://localhost:3000']) {
      const html = draw(`Run \`${code}\` now`)
      expect(html, code).toContain(`<code>${code}</code>`)
      expect(html, code).not.toContain('<a ')
    }
  })

  it('leaves a sentence period inside code out of the link’s address', () => {
    const html = draw('See `http://localhost:3000.` now')
    expect(html).toContain('<a class="code-link" href="http://localhost:3000" target="_blank" rel="noreferrer"><code>http://localhost:3000.</code></a>')
  })

  it('drops an unbalanced closing parenthesis but keeps a balanced one', () => {
    expect(draw('(see `https://example.com/a)`)')).toContain('href="https://example.com/a"')
    expect(draw('See `https://example.com/a_(b)` now')).toContain('href="https://example.com/a_(b)"')
  })

  it('keeps code whose address is only punctuation as code', () => {
    const html = draw('Run `http://.` now')
    expect(html).toContain('<code>http://.</code>')
    expect(html).not.toContain('<a ')
  })

  it('keeps an address with a blank to fill in as code', () => {
    for (const code of ['https://example.com/users/{id}', 'https://{host}/x', 'https://example.com/${RESOURCE}', 'https://example.com/<path>', 'https://example.com/$RESOURCE', 'https://example.com/users/:id', 'http://localhost:PORT']) {
      expect(codeWebAddress(code), code).toBeNull()
      expect(draw(`Call \`${code}\` now`), code).not.toContain('<a ')
    }
  })

  it('keeps a real address’s dollar sign, and leaves full-width punctuation out', () => {
    expect(codeWebAddress('https://example.com/items?$filter=new')).toBe('https://example.com/items?$filter=new')
    expect(codeWebAddress('https://example.com/a。')).toBe('https://example.com/a')
    expect(codeWebAddress('http://localhost:3000！')).toBe('http://localhost:3000')
  })

  it('trims a long run of closing parentheses at once', () => {
    const started = performance.now()
    expect(codeWebAddress(`http://x/${')'.repeat(50_000)}`)).toBe('http://x/')
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('keeps a web address in a fenced code block as code', () => {
    const html = draw('```\nhttp://localhost:3000\n```')
    expect(html).not.toContain('<a ')
    expect(html).toContain('http://localhost:3000')
  })

  it('keeps a bare address in prose a link as before', () => {
    expect(draw('Running at http://localhost:3000 now')).toContain('<a href="http://localhost:3000" target="_blank" rel="noreferrer">http://localhost:3000</a>')
  })

  it('does not put a link inside a link when the code span is the link’s words', () => {
    const html = draw('[`http://localhost:3000`](https://example.com/page)')
    expect(anchors(html)).toBe(1)
    expect(html).not.toContain('href="http://localhost:3000"')
    expect(html).toContain('<code>http://localhost:3000</code>')
  })

  it('draws it as a link in an outside sender’s report too, without fetching anything', () => {
    const html = draw('Report: `https://example.com/status`', true)
    expect(html).toContain('<a class="code-link" href="https://example.com/status" target="_blank" rel="noreferrer"><code>https://example.com/status</code></a>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('link-favicon')
    expect(anchors(draw('[`http://localhost:3000`](https://example.com/page)', true))).toBe(1)
  })
})
