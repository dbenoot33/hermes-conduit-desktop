/**
 * The demo's world: four bots and the chats they've had with a made-up
 * person. Times are set back from the moment the page opens, so the list
 * always reads Today, Yesterday and earlier.
 */

export interface DemoBot {
  name: string
  title: string
  description: string
  model: string
  pinned?: boolean
}

export interface DemoRow {
  role: 'user' | 'assistant' | 'tool'
  text?: string
  name?: string
  context?: string | null
  args?: unknown
  tool_call_id?: string
  timestamp: number
  row_id: number
}

export interface DemoChat {
  id: string
  profile: string
  title: string
  activeAt: number
  rows: DemoRow[]
  botChat?: boolean
  pinned?: boolean
}

const opened = Date.now()
export const now = () => Date.now()

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export const BOTS: DemoBot[] = [
  {
    name: 'default',
    title: 'Hermes',
    description: 'Your everyday assistant: plans, errands, reminders and the morning brief.',
    model: 'anthropic/claude-sonnet-4.5',
    pinned: true
  },
  {
    name: 'atlas',
    title: 'Atlas',
    description: 'Research and comparisons, with sources.',
    model: 'google/gemini-2.5-pro'
  },
  {
    name: 'forge',
    title: 'Forge',
    description: 'Writes, runs and fixes code on your machine.',
    model: 'openai/gpt-5-codex'
  },
  {
    name: 'juniper',
    title: 'Juniper',
    description: 'Home, meals and the family calendar.',
    model: 'nousresearch/hermes-4-70b'
  }
]

let nextRow = 1

/** Midnight of the day the page opened, in the visitor's time zone. */
const today = new Date(opened).setHours(0, 0, 0, 0)
/** The demo is written as if opened at 2 PM: a chat less than 14 hours old is from today. */
const WRITTEN_AT = 14 * HOUR

/**
 * A chat's rows, the first `ago` before the page opened and each a couple of
 * minutes after the last, kept on the day they were written for however early
 * the visitor opens the page. Today's chats are squeezed into the hours since
 * midnight, in the same order; older ones sit at the clock time they'd have
 * with the page opened at 2 PM. So nothing slides into a folded section after
 * midnight (and the website smoke test's chat-list step with it).
 */
function rows(ago: number, list: Omit<DemoRow, 'timestamp' | 'row_id'>[]): DemoRow[] {
  const at = (i: number) => {
    const back = ago - i * 2 * MIN
    if (ago < WRITTEN_AT) return opened - back * Math.min(1, (opened - today) / WRITTEN_AT)
    return today + WRITTEN_AT - back
  }
  return list.map((row, i) => ({ ...row, timestamp: at(i) / 1000, row_id: nextRow++ }))
}

function chat(id: string, profile: string, title: string, ago: number, list: Omit<DemoRow, 'timestamp' | 'row_id'>[], extra: Partial<DemoChat> = {}): DemoChat {
  const r = rows(ago, list)
  return { id, profile, title, activeAt: (r[r.length - 1]?.timestamp ?? (opened - ago) / 1000) * 1000, rows: r, ...extra }
}

const show = (cards: unknown[], next: string[] = []) => ({
  role: 'tool' as const,
  name: 'conduit_show',
  args: { cards },
  text: JSON.stringify({ ok: true, cards, next })
})

export const CHATS: DemoChat[] = [
  chat(
    'demo-hermes-botchat',
    'default',
    'Hermes',
    35 * MIN,
    [
      { role: 'user', text: 'Morning! Anything I should know before I head out?' },
      {
        role: 'tool',
        name: 'calendar_list',
        context: 'Today',
        args: { day: 'today' },
        text: JSON.stringify({ events: [{ time: '10:00', title: 'Design review' }, { time: '13:30', title: 'Dentist' }] })
      },
      {
        role: 'tool',
        name: 'weather',
        context: 'Home',
        args: { place: 'home' },
        text: JSON.stringify({ now: '14°C, light rain', later: 'clearing by 3 pm' })
      },
      {
        role: 'assistant',
        text:
          "Good morning! Three things:\n\n- **Rain until about 3 pm**, so take the umbrella.\n- **Design review at 10:00.** I put last week's notes at the top of the doc.\n- **Dentist at 13:30.** Leave by 13:05, since the 52 bus is running late today.\n\nI'll ping you on your Watch at 13:00."
      }
    ],
    { botChat: true }
  ),
  chat('demo-lisbon', 'default', 'Weekend in Lisbon', 3 * HOUR, [
    { role: 'user', text: 'Plan a relaxed weekend in Lisbon for two. We land Friday at 6 pm.' },
    { role: 'tool', name: 'web_search', context: 'Lisbon weekend food and viewpoints', args: { query: 'Lisbon weekend food and viewpoints' }, text: '8 results' },
    show(
      [
        {
          type: 'timeline',
          title: 'Lisbon, Friday to Sunday',
          timeline: [
            {
              label: 'Friday',
              title: 'Arrive',
              stops: [
                { time: '18:00', text: 'Land at LIS, metro to Baixa-Chiado', note: 'About 25 minutes' },
                { time: '20:30', text: 'Dinner at a tasca in Alfama', place: 'Alfama' }
              ]
            },
            {
              label: 'Saturday',
              title: 'Belém and the river',
              stops: [
                { time: '10:00', text: 'Pastéis de nata, then the monastery', place: 'Belém' },
                { time: '15:00', text: 'Tram 28 up to the castle' },
                { time: '19:30', text: 'Sunset at the Senhora do Monte viewpoint' }
              ]
            },
            {
              label: 'Sunday',
              title: 'Slow morning',
              stops: [
                { time: '11:00', text: 'LX Factory market and brunch' },
                { time: '16:00', text: 'Back to the airport' }
              ]
            }
          ]
        }
      ],
      ['Book the Friday dinner', 'Swap Sunday for Sintra']
    ),
    {
      role: 'assistant',
      text: "Here's a weekend that keeps the walking light and the evenings free. Saturday is the busy day; Sunday stays slow before your flight. Want me to book the Friday dinner?"
    }
  ]),
  chat('demo-flaky-test', 'forge', 'Fix the flaky login test', 5 * HOUR, [
    { role: 'user', text: 'The login test fails about one run in five on CI. Can you find out why?' },
    { role: 'tool', name: 'terminal', context: 'npm test -- login --repeat 20', args: { command: 'npm test -- login --repeat 20' }, text: '16 passed, 4 failed\nTimeoutError: waiting for selector "#welcome"' },
    { role: 'tool', name: 'read_file', context: 'tests/login.spec.ts', args: { path: 'tests/login.spec.ts' }, text: "await page.click('#sign-in')\nawait page.waitForSelector('#welcome', { timeout: 2000 })" },
    { role: 'tool', name: 'patch', context: 'tests/login.spec.ts', args: { path: 'tests/login.spec.ts' }, text: 'Applied 1 change' },
    { role: 'tool', name: 'terminal', context: 'npm test -- login --repeat 50', args: { command: 'npm test -- login --repeat 50' }, text: '50 passed' },
    {
      role: 'assistant',
      text:
        "Found it. The test waited a fixed 2 seconds for the welcome screen, and on a busy CI runner the sign-in request sometimes takes longer.\n\nI changed it to wait for the sign-in response instead of the clock:\n\n```ts\nawait Promise.all([\n  page.waitForResponse(r => r.url().endsWith('/api/session') && r.ok()),\n  page.click('#sign-in')\n])\nawait expect(page.locator('#welcome')).toBeVisible()\n```\n\nIt passed **50 runs in a row**. The change is on the branch `fix/login-wait`."
    }
  ]),
  chat('demo-ebikes', 'atlas', 'Compare e-bikes under $2,000', DAY + 2 * HOUR, [
    { role: 'user', text: 'Compare three good commuter e-bikes under $2,000. I ride 12 km each way with one big hill.' },
    { role: 'tool', name: 'web_search', context: 'commuter e-bike under 2000 review 2026', args: { query: 'commuter e-bike under 2000 review 2026' }, text: '12 results' },
    { role: 'tool', name: 'web_extract', context: '3 review pages', args: { urls: 3 }, text: 'Read 3 pages' },
    show([
      {
        type: 'table',
        title: 'Three commuters for a hilly 12 km',
        table: {
          columns: ['Bike', 'Motor', 'Range', 'Weight', 'Price'],
          rows: [
            ['Northline C2', 'Mid-drive, 65 Nm', '90 km', '22 kg', '$1,899'],
            ['Urbanite Step', 'Hub, 45 Nm', '70 km', '24 kg', '$1,450'],
            ['Kestrel Lite', 'Hub, 40 Nm', '60 km', '17 kg', '$1,699']
          ]
        }
      }
    ]),
    {
      role: 'assistant',
      text: 'For your hill, the **Northline C2** is the one: a mid-drive motor climbs far better than a hub motor at the same power. If you carry the bike up stairs, the **Kestrel Lite** is 5 kg lighter but will feel the hill. The Urbanite is the budget pick.'
    }
  ]),
  chat('demo-meals', 'juniper', 'Meal plan for the week', 2 * DAY + 4 * HOUR, [
    { role: 'user', text: 'Plan dinners Monday to Friday, vegetarian, nothing over 30 minutes, and make the shopping list.' },
    show([
      {
        type: 'checklist',
        title: 'Shopping list',
        checklist: [
          { text: 'Chickpeas (2 cans)', done: true },
          { text: 'Halloumi', done: true },
          { text: 'Baby spinach' },
          { text: 'Gnocchi (2 packs)' },
          { text: 'Coconut milk' },
          { text: 'Limes and coriander' }
        ]
      }
    ]),
    {
      role: 'assistant',
      text: "Here's the week:\n\n1. **Monday:** chickpea and spinach curry\n2. **Tuesday:** crispy gnocchi with tomatoes\n3. **Wednesday:** halloumi tacos\n4. **Thursday:** coconut lentil soup\n5. **Friday:** pizza night\n\nThe shopping list is above. I'll add it to your Thursday grocery order."
    }
  ]),
  chat(
    'demo-atlas-botchat',
    'atlas',
    'Atlas',
    3 * DAY,
    [
      { role: 'user', text: 'Keep an eye on the price of the Northline C2 and tell me if it drops under $1,700.' },
      { role: 'tool', name: 'cronjob', context: 'Every morning at 8:00', args: { schedule: '0 8 * * *' }, text: 'Scheduled' },
      { role: 'assistant', text: "Done. I'll check four shops every morning at 8:00 and message you here the moment one goes under $1,700." }
    ],
    { botChat: true }
  ),
  chat('demo-hermes-w1', 'default', 'Plan the Lisbon weekend', 20 * MIN, [
    { role: 'user', text: 'Plan a relaxed weekend in Lisbon for two. We land Friday at 6 pm.' },
    {
      role: 'tool',
      name: 'conduit_work_progress',
      context: 'Plan the Lisbon weekend',
      args: { steps: [{ text: 'Read the trip notes', state: 'done' }, { text: 'Compare neighbourhoods to stay in', state: 'doing' }, { text: 'Draft a day-by-day plan', state: 'todo' }] },
      text: JSON.stringify({ ok: true })
    },
    { role: 'assistant', text: 'On it. I have read your trip notes and I am comparing neighbourhoods for a quiet base with easy tram access. Next I will draft the day-by-day plan.' }
  ]),
  chat('demo-garden', 'juniper', 'When to plant tomatoes', 6 * DAY, [
    { role: 'user', text: 'When should I plant tomatoes outside this year?' },
    { role: 'assistant', text: 'Once nights stay above 10°C, which for you is usually the second week of May. Start seeds indoors around late March so they are ready.' }
  ])
]

/** The task board: a few tasks in each lane, some taken by a bot; Blocked says why (`block_kind`), Done when (`done_days_ago`). */
export const TASKS = [
  { id: 't-101', title: 'Draft the Q3 newsletter', body: 'Three sections: product news, a customer story, upcoming events.', assignee: 'default', status: 'running', priority: 2, progress: { done: 2, total: 3 }, latest_summary: 'Two sections written; picking the customer story.' },
  { id: 't-102', title: 'Renew car insurance', body: 'Compare at least three quotes before the 20th.', assignee: 'atlas', status: 'review', priority: 3, latest_summary: 'Found three quotes; the cheapest is $41 a month less.' },
  { id: 't-103', title: 'Fix the flaky login test', assignee: 'forge', status: 'done', priority: 2, done_days_ago: 1, result: 'Waits for the sign-in response now; 50 runs passed.' },
  { id: 't-104', title: 'Book a table for Friday', assignee: 'default', status: 'todo', priority: 1 },
  { id: 't-105', title: 'Clean up old photos in the shared drive', assignee: 'juniper', status: 'todo', priority: 0 },
  { id: 't-106', title: 'Upgrade the website to the new framework', body: 'Move the site over once the design review signs off.', assignee: 'forge', status: 'blocked', priority: 1, block_kind: 'needs_input', latest_summary: 'Should the blog move now too, or after the review on Thursday?', block_reason: 'Should the blog move now too, or after the review on Thursday?' },
  { id: 't-109', title: 'Export last month’s card spending', body: 'One CSV, by category.', assignee: 'atlas', status: 'blocked', priority: 0, block_kind: 'capability', latest_summary: 'Needs read access to the bank’s export page.', block_reason: 'Needs read access to the bank’s export page.' },
  { id: 't-107', title: 'Plan the team offsite', status: 'triage', priority: 1 },
  { id: 't-110', title: 'Back up the family photos', assignee: 'juniper', status: 'done', priority: 0, done_days_ago: 12, result: 'Copied 4,212 photos to the external drive.' },
  { id: 't-108', title: 'Order a birthday present for Sam', assignee: 'juniper', status: 'done', priority: 2, done_days_ago: 3, result: 'Ordered the ceramics class voucher; arrives Wednesday.' }
]

/** Scheduled jobs. */
export const JOBS = [
  { id: 'job-brief', name: 'Morning brief', prompt: 'Brief me on the weather, my calendar and anything urgent.', profile: 'default', schedule: { kind: 'cron', expr: '0 7 * * 1-5', display: 'Weekdays at 7:00' }, enabled: true, deliver: 'conduit' },
  { id: 'job-price', name: 'E-bike price watch', prompt: 'Check the price of the Northline C2 at four shops.', profile: 'atlas', schedule: { kind: 'cron', expr: '0 8 * * *', display: 'Every day at 8:00' }, enabled: true, deliver: 'conduit' },
  { id: 'job-backup', name: 'Back up the notes repo', prompt: 'Commit and push any changes in ~/notes.', profile: 'forge', schedule: { kind: 'interval', minutes: 360, display: 'Every 6 hours' }, enabled: true, deliver: 'local' },
  { id: 'job-groceries', name: 'Grocery order', prompt: 'Build the grocery order from this week’s meal plan.', profile: 'juniper', schedule: { kind: 'cron', expr: '0 18 * * 4', display: 'Thursdays at 18:00' }, enabled: false, deliver: 'conduit' }
]

/** What Pulse noticed across the chats. */
export const PULSE_CARDS = [
  { kind: 'brief', level: 'screen', title: 'Morning brief', quote: '', news: 'Two things wait on you today, and the afternoon is free.', why: '', profile: 'default', chat_id: '', chat_title: '', topic: '', looked: ['calendar'], look: { shape: 'brief', facts: { summary: 'Two things wait on you today, and the afternoon is free.', today: ['11:00 Weekly sync (30 min)', '15:30 Call with the landlord'], open: ['Book the Friday dinner in Alfama', 'Compare the car insurance quotes', 'Merge the login fix'] } } },
  { kind: 'followup', item_id: 41, level: 'screen', title: 'Book the Friday dinner in Alfama?', quote: 'Want me to book the Friday dinner?', news: 'Tables for two at 20:30 are still open at two tascas.', why: 'You asked for a Lisbon weekend and didn’t answer about dinner.', profile: 'default', chat_id: 'demo-lisbon', chat_title: 'Weekend in Lisbon', topic: 'plan', looked: ['web'] },
  { kind: 'noticed', level: 'push', title: 'Car insurance renews in 5 days', quote: '', news: 'Atlas found three quotes; the best saves $41 a month.', why: 'The renewal date is on your task board.', profile: 'atlas', chat_id: '', chat_title: '', topic: 'deadline', looked: ['calendar'] },
  { kind: 'followup', item_id: 42, level: 'screen', title: 'Open a pull request for the login fix?', quote: 'The change is on the branch fix/login-wait.', news: 'The branch is still unmerged.', why: 'Forge fixed the test yesterday and the branch is waiting.', profile: 'forge', chat_id: 'demo-flaky-test', chat_title: 'Fix the flaky login test', topic: 'promise', looked: [] },
  { kind: 'noticed', level: 'screen', title: 'Nightly backup failed', quote: '', news: 'The nightly backup failed twice: the disk is full.', why: 'Forge watches the backup job.', profile: 'forge', chat_id: '', chat_title: '', topic: 'watch', looked: [], look: { shape: 'status', facts: { label: 'Nightly backup', state: 'fail' } } }
]

/** Links the bots shared, for Artifacts. */
export const LINKS = [
  { name: 'Lisbon tram 28 guide', url: 'https://en.wikipedia.org/wiki/Lisbon_tramway_network', session_id: 'demo-lisbon', session_title: 'Weekend in Lisbon' },
  { name: 'Playwright: waiting for responses', url: 'https://playwright.dev/docs/network', session_id: 'demo-flaky-test', session_title: 'Fix the flaky login test' },
  { name: 'How mid-drive e-bike motors work', url: 'https://en.wikipedia.org/wiki/Electric_bicycle', session_id: 'demo-ebikes', session_title: 'Compare e-bikes under $2,000' },
  { name: 'Hermes Agent', url: 'https://hermes-agent.nousresearch.com/', session_id: 'demo-hermes-botchat', session_title: 'Hermes' }
]

/** The bots' workstreams for the demo's Work panel: one running, with its chat. */
export const WORKSTREAMS: Record<string, Record<string, unknown>[]> = {
  default: [
    {
      ref: 'W1',
      kind: 'workstream',
      status: 'running',
      title: 'Plan the Lisbon weekend',
      goal: 'A relaxed weekend in Lisbon for two.',
      session_id: 'demo-hermes-w1',
      checklist: [
        { text: 'Read the trip notes', state: 'done' },
        { text: 'Compare neighbourhoods to stay in', state: 'doing' },
        { text: 'Draft a day-by-day plan', state: 'todo' }
      ],
      step: 'Searching stays in Baixa and Alfama',
      actions: ['send', 'stop'],
      manage: ['pin'],
      updated_at: 0
    }
  ]
}
