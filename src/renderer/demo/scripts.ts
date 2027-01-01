/**
 * What the demo's bots answer. A typed message picks a scripted turn by the
 * words in it; anything else gets a reply that says what the demo can show.
 * Each turn is a few tool steps and a reply, streamed as a real one is.
 */

export type TurnStep =
  | { kind: 'tool'; name: string; context?: string; args?: unknown; result: unknown; summary?: string; ms?: number; /** What it reports on the way, spread over its time. */ progress?: string[] }
  | { kind: 'think'; text: string }
  | { kind: 'say'; text: string }

/** The follow-ups offered under a reply: each one a scripted turn below. */
export const SUGGESTIONS = ['Plan a day trip for Saturday', 'Compare three laptops for travel', 'Why is my build slow?', 'What should I cook tonight?']

const show = (cards: unknown[], next: string[] = []): TurnStep => ({
  kind: 'tool',
  name: 'conduit_show',
  args: { cards },
  result: { ok: true, cards, next },
  ms: 500
})

/** What the made-up caller says on a demo call, one line a turn (microphone.ts). */
export const CALL_LINES = ["What's on my calendar this afternoon?", 'Remind me to leave for the dentist at one.', "Thanks, that's all for now."]

interface Script {
  match: RegExp
  steps: () => TurnStep[]
}

const SCRIPTS: Script[] = [
  {
    match: /\b(calendar|schedule|afternoon|today|agenda)\b/i,
    steps: () => [
      { kind: 'tool', name: 'calendar_list', context: 'This afternoon', args: { day: 'today' }, result: { events: [{ time: '13:30', title: 'Dentist' }, { time: '16:00', title: 'Call with Sam' }] }, ms: 700 },
      { kind: 'say', text: 'Two things this afternoon: the dentist at half past one, then a call with Sam at four. Nothing after that, so your evening is free.' }
    ]
  },
  {
    match: /\b(remind|reminder|alarm)\b/i,
    steps: () => [
      { kind: 'tool', name: 'cronjob', context: 'Today at 13:00', args: { at: '13:00' }, result: 'Scheduled', ms: 600 },
      { kind: 'say', text: "Done. I'll remind you at one o'clock, on your phone and your Watch." }
    ]
  },
  {
    match: /\b(thanks|thank you|that's all|bye)\b/i,
    steps: () => [{ kind: 'say', text: "You're welcome. Talk soon!" }]
  },
  // A command that moves on by itself, then a wait with a known length and a tool that says how far it is: the step's label and its bars (issue 2690).
  {
    match: /\b(wait|keep an eye|check back)\b/i,
    steps: () => [
      { kind: 'tool', name: 'terminal', context: 'pnpm build', args: { command: 'pnpm build', timeout: 300 }, result: { status: 'yielded_to_background', session_id: 'proc_demo', exit_code: null, output: '' }, ms: 900 },
      { kind: 'tool', name: 'process_manage', context: 'wait proc_demo', args: { action: 'wait', session_id: 'proc_demo', timeout: 20 }, result: { status: 'exited', exit_code: 0, output: 'Built in 12s' }, ms: 12000 },
      { kind: 'tool', name: 'mcp_images_upscale', context: '4 pictures', args: { count: 4 }, result: 'Done', ms: 8000, progress: ['Picture 1 of 4', 'Picture 2 of 4', 'Picture 3 of 4', 'Picture 4 of 4'] },
      { kind: 'say', text: 'The build finished in 12 seconds, with no errors.' }
    ]
  },
  // Before the trip: "Compare three laptops for travel" is a comparison.
  {
    match: /\b(compare|laptop|which|best|buy|vs|versus|review)\b/i,
    steps: () => [
      { kind: 'tool', name: 'web_search', context: 'best travel laptop 2026', args: { query: 'best travel laptop 2026' }, result: '14 results', ms: 1200 },
      { kind: 'tool', name: 'web_extract', context: '4 review pages', args: { urls: 4 }, result: 'Read 4 pages', ms: 1000 },
      show([
        {
          type: 'table',
          title: 'Travel laptops',
          table: {
            columns: ['Laptop', 'Weight', 'Battery', 'Price'],
            rows: [
              ['Aero 13', '1.1 kg', '18 h', '$1,299'],
              ['Nimbus Fold', '0.98 kg', '14 h', '$1,549'],
              ['Pathfinder 14', '1.4 kg', '20 h', '$1,099']
            ]
          }
        }
      ]),
      {
        kind: 'say',
        text: 'If you fly a lot, the **Aero 13** is the sweet spot: light enough to forget it is in your bag and a full day of battery. The **Pathfinder 14** costs less and lasts longer, but you will feel the extra 300 g.'
      }
    ]
  },
  {
    match: /\b(trip|travel|weekend|day out|visit|itinerary|saturday|sintra|dinner|book)\b/i,
    steps: () => [
      { kind: 'tool', name: 'web_search', context: 'day trip ideas near you', args: { query: 'day trip ideas' }, result: '9 results', ms: 1100 },
      { kind: 'tool', name: 'weather', context: 'Saturday', args: { day: 'saturday' }, result: { forecast: '21°C, sunny' }, ms: 700 },
      show(
        [
          {
            type: 'timeline',
            title: 'Saturday by the coast',
            timeline: [
              {
                label: 'Saturday',
                title: 'Sunny, 21°C',
                stops: [
                  { time: '09:15', text: 'Train to the coast', note: 'Platform 4, 55 minutes' },
                  { time: '11:00', text: 'Cliff walk to the lighthouse', place: '6 km, easy' },
                  { time: '13:30', text: 'Lunch at the harbour', place: 'Fish market' },
                  { time: '17:40', text: 'Train home' }
                ]
              }
            ]
          }
        ],
        ['Make it a bit more relaxed', 'Add it to my calendar']
      ),
      {
        kind: 'say',
        text: "Saturday looks perfect: sunny and 21°C. Here's an easy day by the coast with a walk you can do in trainers and lunch by the water. Want me to put it in your calendar and set a reminder for the 09:15 train?"
      }
    ]
  },
  {
    match: /\b(code|build|bug|test|slow|error|fix|deploy|script|repo)\b/i,
    steps: () => [
      { kind: 'tool', name: 'terminal', context: 'npm run build -- --profile', args: { command: 'npm run build -- --profile' }, result: 'Built in 94.2 s\nimages: 61.8 s', ms: 1600 },
      { kind: 'tool', name: 'read_file', context: 'vite.config.ts', args: { path: 'vite.config.ts' }, result: 'imagemin({ optimizationLevel: 7 })', ms: 600 },
      { kind: 'tool', name: 'patch', context: 'vite.config.ts', args: { path: 'vite.config.ts' }, result: 'Applied 1 change', ms: 700 },
      { kind: 'tool', name: 'terminal', context: 'npm run build', args: { command: 'npm run build' }, result: 'Built in 31.5 s', ms: 1200 },
      {
        kind: 'say',
        text: "Two thirds of the build was image compression running at its slowest setting on every build. I moved it to release builds only:\n\n```ts\nimagemin({ optimizationLevel: process.env.RELEASE ? 7 : 1 })\n```\n\nThe build went from **94 s to 31 s**. Want me to open a pull request?"
      }
    ]
  },
  {
    match: /\b(cook|dinner|recipe|meal|eat|food|lunch|hungry)\b/i,
    steps: () => [
      { kind: 'tool', name: 'read_file', context: 'Pantry list', args: { path: 'pantry.md' }, result: 'eggs, rice, spinach, feta, lemons', ms: 600 },
      show([
        {
          type: 'steps',
          title: 'Lemony spinach and feta rice, 20 minutes',
          steps: [
            { text: 'Rinse 1 cup of rice and simmer it with 2 cups of water', timer: 900 },
            { text: 'Wilt the spinach in a pan with olive oil and garlic', timer: 180 },
            { text: 'Fold in the rice, crumbled feta and the zest of a lemon' },
            { text: 'Top each bowl with a fried egg' }
          ]
        }
      ]),
      { kind: 'say', text: 'You have everything for this one already: eggs, rice, spinach, feta and lemons. It takes about 20 minutes and leaves one pan to wash.' }
    ]
  }
]

const FALLBACK = (): TurnStep[] => [
  {
    kind: 'say',
    text: "This is the CollaborativeIA demo, so I'm reading from a script rather than a real model. With your own Hermes, I'd answer anything here and use your tools, files and accounts.\n\nTry one of these to see what a reply can hold: a plan, a comparison table, code fixed on your machine, or a recipe with timers."
  },
  show(
    [
      {
        type: 'list',
        title: 'Things to try',
        list: SUGGESTIONS.map(title => ({ title }))
      }
    ],
    SUGGESTIONS
  )
]

export function scriptFor(text: string, _profile: string): TurnStep[] {
  return (SCRIPTS.find(script => script.match.test(text))?.steps ?? FALLBACK)()
}
