// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { plainPreview } from '../src/renderer/src/state/feeds'
import { decodeInboxList } from '../src/renderer/src/state/inbox'
import { inboxPreview } from '../src/renderer/src/state/inboxPreview'

const { Inbox } = (await import('../src/renderer/src/components/Inbox' as string)) as { Inbox: FunctionComponent<Record<string, unknown>> }

describe("a scheduled job's preview (hermes-conduit issue 5309)", () => {
  // The phone's cases: HermesInboxTests.
  it.each([
    ['## Health check **All services are up.** - Last backup: 2:10 am - Certificates: valid for 71 days', 'Health check All services are up. - Last backup: 2:10 am - Certificates: valid for 71 days'],
    ['# Report ### Disks `/var` is 91% full', 'Report Disks /var is 91% full'],
    ['| Host | State | |---|:---:| | web | up |', 'Host · State · web · up'],
    ['```text all good ```', 'all good'],
    ['> - [The log](https://example.com/log) is clean', 'The log is clean'],
    ['Ticket # 4 is open in C# and a | b stays', 'Ticket # 4 is open in C# and a | b stays'],
    ['  Working...  ', 'Working...'],
    ['~~~~ code here and more', 'code here and more'],
    ['```c# var x = 1;', 'var x = 1;'],
    ['```python3.11 import os', 'import os'],
    ['>= 3 hosts down', '>= 3 hosts down'],
    ['``` x = 2**3 + 4**5 ```', 'x = 2**3 + 4**5'],
    ['Changed: ```python class A: def __init__(self): pass ``` **Done**', 'Changed: class A: def __init__(self): pass Done'],
    ['```bash ## restart systemctl restart x ```', '## restart systemctl restart x'],
    ['Copied ``` cp src/**/*.ts test/**/*.ts', 'Copied cp src/**/*.ts test/**/*.ts'],
    ['Use `handlers[name](event)` and `## Notes`', 'Use handlers[name](event) and ## Notes'],
    ['**Run `make **all**` now**', 'Run make **all** now'],
    ['| A | B | |:-:|--| | 1 | **2** |', 'A · B · 1 · 2'],
    ['| A | |---| | - | - |', 'A · - · -'],
    // Code as written (hermes-conduit#5350): a backtick in it, a pipe beside a table, a fence closed by a longer one.
    ["```python print('`'); x = 2**3 + 4**5 ``` **Done**", "print('`'); x = 2**3 + 4**5 Done"],
    ['Run ``echo `2**3` 4**5`` **now**', 'Run echo `2**3` 4**5 now'],
    ['| A | |---| | `cat a | grep b` |', 'A · cat a | grep b'],
    ['~~~text x ~~~~ **Done**', 'x Done'],
    // Code held inside other code comes back as written, and a fence no other one closes runs to the end.
    ['Run `foo ``` 2**3 ``` 4**5` **now**', 'Run foo 2**3 4**5 now'],
    ['~~~~text x ~~~ y', 'x ~~~ y']
  ])('draws %j as plain text', (raw, plain) => {
    expect(inboxPreview(raw)).toBe(plain)
  })

  it('draws the rows with it, and says No preview when nothing is left', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    const root = createRoot(host)
    const row = (id: string, preview: string) => ({ session_id: id, job_id: 'j', job_name: id, delivered_at: 1, preview, unread: true })
    const { items } = decodeInboxList({ items: [row('a', '## Health **All up.** ``` x = 2**3 ```'), row('b', '``` ```')] })
    const nothing = () => {}
    const feeds = { rows: [], stores: [], offered: false, loading: false, reload: nothing }
    await act(async () =>
      root.render(
        createElement(Inbox, {
          connected: true,
          available: true,
          unsupported: false,
          loaded: true,
          loadError: null,
          items,
          refreshing: false,
          onRefresh: nothing,
          onOpenItem: nothing,
          onToggleRead: nothing,
          deleting: () => async () => false,
          feeds,
          dashboardUrl: null,
          onAskFeed: nothing
        })
      )
    )
    expect([...host.querySelectorAll('.inbox-row-preview')].map(el => el.textContent)).toEqual(['Health All up. x = 2**3', 'No preview'])
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it("keeps the code in a feed report's row too", () => {
    expect(plainPreview('Failed:\n```python\nx = 2**3 + 4**5\n```\n*see* `__init__`')).toBe('Failed: x = 2**3 + 4**5 see __init__')
    expect(plainPreview("~~~python\nprint('`', 2**3 + 4**5)\n~~~~\n**Done**")).toBe("print('`', 2**3 + 4**5) Done")
  })
})
