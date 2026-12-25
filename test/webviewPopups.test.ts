import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WEBVIEW_POPUPS } from '../src/renderer/src/state/webviewPopups'

/** Every .tsx file under a folder. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return name.endsWith('.tsx') ? [path] : []
  })
}

describe('<webview> popups', () => {
  // Without allowpopups Electron drops a link's new window before setWindowOpenHandler hears of it: a left click on
  // a link in a chat docked from another dashboard did nothing. The main process decides where each one opens.
  it('lets every <webview> hand its new windows to the main process', () => {
    const tags = sources(join(__dirname, '../src/renderer/src')).flatMap(path =>
      [...readFileSync(path, 'utf8').matchAll(/<webview\s[\s\S]*?\/>/g)].map(match => ({ path, tag: match[0] }))
    )
    expect(tags.length).toBeGreaterThanOrEqual(5)
    expect(tags.filter(({ tag }) => !tag.includes('{...WEBVIEW_POPUPS}')).map(({ path }) => path)).toEqual([])
  })

  it('sets the attribute as text, which React writes', () => {
    expect(WEBVIEW_POPUPS).toEqual({ allowpopups: 'true' })
  })
})
