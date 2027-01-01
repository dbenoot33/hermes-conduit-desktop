import { pageColor, type PageTheme } from './pageTheme'
import { presentsAsSlides } from './livePresentation'

export const SLIDE_WIDTH = 1280
export const SLIDE_HEIGHT = 720
export const SLIDE_SCALE = 2
export const SLIDE_HTML_LIMIT = 8 * 1024 * 1024

export type SlidePdfError = 'unsupported' | 'too-large' | 'busy' | 'cancelled' | 'failed'
export type SlidePdfPrepared = { kind: 'ready'; count: number } | { kind: SlidePdfError; slide?: number }
export type SlidePdfSaved = 'saved' | 'cancelled' | 'failed' | 'expired'
export type SlidePdfSource = { id: string; html: string; theme: PageTheme | null }

export function validSlideId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
}
export function slidePdfSource(value: unknown): SlidePdfSource | null {
  if (!value || typeof value !== 'object') return null
  const { id, html, theme } = value as SlidePdfSource
  if (!validSlideId(id) || typeof html !== 'string' || html.length > SLIDE_HTML_LIMIT || !presentsAsSlides(html)) return null
  if (theme === null) return { id, html, theme }
  if (!theme || typeof theme !== 'object' || typeof theme.light !== 'boolean') return null
  const colors = ['foreground', 'mutedForeground', 'accent', 'border', 'card', 'background'] as const
  // Only the existing validated color syntax enters the export's CSS prelude.
  const copy = { light: theme.light } as PageTheme
  for (const color of colors) {
    if (typeof theme[color] !== 'string' || theme[color].length > 80) return null
    copy[color] = pageColor(theme[color]) ?? ''
  }
  return { id, html, theme: copy }
}
