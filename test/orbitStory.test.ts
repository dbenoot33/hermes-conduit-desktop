// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrbitStory, STORY_END, STORY_STILLS, beatAt, storyJobs, type StoryParts, type StoryPlace } from '../src/renderer/src/state/orbitStory'

/** The Workstreams guide's drawing (state/orbitStory.ts): what each moment shows, and that it takes everything back. */
const make = (tag: string, inside = '') => {
  const el = document.createElement(tag)
  el.innerHTML = inside
  return el
}
let parts: StoryParts
let list: HTMLElement
let place: Extract<StoryPlace, { kind: 'rows' }>
let ended: ReturnType<typeof vi.fn>
let story: OrbitStory | null
const drawn = (at: StoryPlace = place) => (story = new OrbitStory(parts, storyJobs(), at, document.body, ended as () => void))

beforeEach(() => {
  vi.useFakeTimers()
  const all = (n: number, inside = '') => Array.from({ length: n }, () => make('span', inside))
  parts = { stage: make('div'), canvas: make('canvas') as HTMLCanvasElement, hub: make('span'), example: make('span'), asks: all(2), times: all(2), lanes: all(2, '<span class="story-mark"><i></i></span><b></b><small></small>'), answers: all(2), steer: make('span') }
  parts.stage.append(parts.canvas, ...parts.asks, ...parts.times, ...parts.lanes, ...parts.answers, parts.steer)
  list = make('section', '<div><button></button><button></button></div>')
  list.className = 'bot-side'
  const rows = [...list.querySelectorAll('button')]
  for (const row of rows) row.innerHTML = '<span class="bot-side-kid-mark"></span><span class="bot-side-kid-note"></span>'
  place = { kind: 'rows', box: list.firstElementChild as HTMLElement, rows }
  document.body.append(parts.stage, list)
  ended = vi.fn()
  story = null
})
afterEach(() => {
  story?.stop()
  document.body.innerHTML = ''
  vi.useRealTimers()
})
const notes = () => place.rows.map(row => row.querySelector('.bot-side-kid-note')!.textContent)

describe('the Workstreams drawing', () => {
  it('says each beat from its moment on, and dims it as it changes', () => {
    expect(beatAt([[0, 'a'], [2, 'b']], 1).words).toBe('a')
    expect(beatAt([[0, 'a'], [2, 'b']], 2)).toEqual({ words: 'b', clear: 0 })
    expect(beatAt([[0, 'a'], [2, 'b']], 3)).toEqual({ words: 'b', clear: 1 })
  })

  it('tells two messages apart: the second is sent once the first is at work', () => {
    const [first, second] = storyJobs()
    expect(second!.on).toBeGreaterThan(first!.go)
    expect(second!.on).toBeLessThan(first!.at)
    expect(first!.at).toBeLessThan(second!.at)
  })

  it('brings the rows in as the names land, one done while the other is still at work', () => {
    const now = drawn()
    now.seek(3)
    expect(place.rows.map(row => row.style.opacity)).toEqual(['0.000', '0.000'])
    expect(place.rows.every(row => row.tabIndex === -1)).toBe(true)
    now.seek(9)
    expect(place.rows.map(row => row.style.opacity)).toEqual(['1.000', '1.000'])
    expect(place.rows[0]!.classList.contains('tone-done')).toBe(true)
    expect(place.rows[1]!.classList.contains('tone-working')).toBe(true)
    now.seek(STORY_END)
    expect(notes()).toEqual(['Example', 'Example'])
    expect(place.rows.every(row => row.tabIndex === 0)).toBe(true)
  })

  it('shows still pictures under Reduce Motion, up to the end, with no frame asked for', () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame')
    drawn().play(true)
    for (const at of STORY_STILLS) {
      expect(story!.t).toBe(at)
      vi.advanceTimersByTime(1500)
    }
    expect(frame).not.toHaveBeenCalled()
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('takes the stills up from the moment it was at, and one shows the word on its way back in', () => {
    const now = drawn()
    now.seek(4.7)
    now.play(true)
    expect(now.t).toBe(4.7)
    vi.advanceTimersByTime(1500)
    expect(now.t).toBeGreaterThan(4.7)
    // Read in full, below the name it's on its way to.
    const label = parts.steer.style
    const shown = STORY_STILLS.filter(at => (now.seek(at), Number(label.opacity) > 0.9 && !label.transform.includes('scale') && Number(/, ([\d.]+)px/.exec(label.transform)?.[1]) > 120))
    expect(shown).toHaveLength(1)
  })

  it('lets a name be reached by keyboard only once it stands there', () => {
    parts.lanes = parts.lanes.map(lane => Object.assign(document.createElement('button'), { innerHTML: lane.innerHTML }))
    const now = drawn()
    now.seek(3)
    expect(parts.lanes.map(lane => lane.tabIndex)).toEqual([0, -1])
    now.seek(STORY_END)
    expect(parts.lanes.map(lane => lane.tabIndex)).toEqual([0, 0])
  })

  it('doesn’t move the list under the pointer, and lets the rows in once it has left', () => {
    let over = true
    const matches = list.matches.bind(list)
    list.matches = ((query: string) => (query === ':hover' ? over : matches(query))) as typeof list.matches
    let now = 1000
    let tick: FrameRequestCallback = () => {}
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(next => ((tick = next), 1))
    drawn().play(false)
    while (story!.t < 7) tick((now += 40))
    expect(place.box.style.height).toBe('0px')
    expect(place.rows[0]!.style.pointerEvents).toBe('none')
    over = false
    list.dispatchEvent(new Event('mouseleave'))
    tick((now += 40))
    expect(place.rows[0]!.style.pointerEvents).toBe('')
  })

  it('takes its flying names and its marks away when it stops', () => {
    const button = make('button')
    document.body.append(button)
    drawn({ kind: 'spot', el: button, from: 'end' }).seek(7)
    expect(document.querySelectorAll('.story-carry')).toHaveLength(2)
    expect(button.className).toContain('story-lit')
    story!.stop()
    expect(document.querySelectorAll('.story-carry')).toHaveLength(0)
    expect(button.className).toBe('')
  })
})
