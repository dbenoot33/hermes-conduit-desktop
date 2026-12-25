import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { windowButtons } from '../src/renderer/src/state/windowButtons'

describe("the Mac's window buttons (desktop issue 1576)", () => {
  it("macOS 26's and later larger traffic lights are told apart from earlier ones", () => {
    expect(windowButtons('darwin', '27.0.0')).toBe('large')
    expect(windowButtons('darwin', '28.1')).toBe('large')
    expect(windowButtons('darwin', '26.6.2')).toBe('large')
    expect(windowButtons('darwin', '26.0')).toBe('large')
    expect(windowButtons('darwin', '15.7.1')).toBe('standard')
    expect(windowButtons('darwin', '14.6')).toBe('standard')
    expect(windowButtons('darwin', undefined)).toBe('standard')
    expect(windowButtons('win32', '10.0.26100')).toBeNull()
    expect(windowButtons('linux', '6.8.0')).toBeNull()
  })

  it('the rail starts lower under the larger lights, so its first face and badge clear them', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')
    const rail = (selector: string) => {
      const at = css.indexOf(`${selector} .app:has(> .titlebar.bare):not(:has(> .banner)) > .body > .rail {`)
      expect(at).toBeGreaterThan(-1)
      return Number(/padding-top:\s*(\d+)px/.exec(css.slice(at, css.indexOf('}', at)))?.[1])
    }
    const standard = rail("[data-platform='darwin']")
    const large = rail("[data-platform='darwin'][data-window-buttons='large']")
    // The lights end near y 36 before macOS 26 and at y 37 from it, a point lower and wider: 8px clears the badge.
    expect(large - standard).toBe(8)
  })
})
