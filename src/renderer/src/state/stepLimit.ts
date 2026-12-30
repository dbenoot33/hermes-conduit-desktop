/**
 * How long a running step can last, when its own arguments say so (issue 2690): a wait's length or a
 * command's time limit. A most, never a promise: a message, or the process ending, cuts a wait short.
 */
export interface StepLimit {
  seconds: number
  /** A wait on purpose, which the bar is for; a command's limit only shows once it has run a while. */
  wait?: true
}

/** Hermes runs a foreground command asked for longer than this in the background (FOREGROUND_MAX_TIMEOUT, tools/terminal_tool.py). */
const FOREGROUND_MAX_S = 600

const record = (value: unknown): Record<string, unknown> | null => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return null
  try {
    return record(JSON.parse(value))
  } catch {
    return null
  }
}

const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)

/**
 * The limit of a call: the one the host says applies (`deadline_s` in tool.start, from a Hermes that sends it),
 * else the one its arguments give, or undefined. With neither, Hermes uses its host's TERMINAL_TIMEOUT, which
 * the app isn't told, so nothing is guessed.
 */
export function stepLimit(name: string | undefined, args: unknown, deadline?: unknown): StepLimit | undefined {
  const given = record(args)
  const applies = positive(deadline)
  if (applies) return name === 'wait' || given?.action === 'wait' ? { seconds: applies, wait: true } : { seconds: applies }
  if (!given) return undefined
  switch (name) {
    // Hermes' process tool, and the name older hosts have for it.
    case 'process_manage':
    case 'process': {
      const seconds = given.action === 'wait' ? positive(given.timeout) : null
      return seconds ? { seconds, wait: true } : undefined
    }
    // A timed, interruptible wait some Hermes builds add.
    case 'wait': {
      const seconds = positive(given.seconds)
      return seconds ? { seconds, wait: true } : undefined
    }
    case 'terminal': {
      const seconds = given.background === true ? null : positive(given.timeout)
      return seconds && seconds <= FOREGROUND_MAX_S ? { seconds } : undefined
    }
    default:
      return undefined
  }
}

/** How far a running call says it is (`tool.progress`, an MCP server's own progress notifications). */
export interface StepProgress {
  /** 0 to 1; none when the tool gave no total. */
  fraction?: number
  message?: string
}

/** What a `tool.progress` event says, or null when it's nothing to draw. */
export function stepProgress(payload: Record<string, unknown>): StepProgress | null {
  const { progress, total, percent } = payload
  const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const share = number(percent) ? percent / 100 : number(progress) && number(total) && total > 0 ? progress / total : undefined
  const message = typeof payload.message === 'string' ? payload.message.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  if (share === undefined && !message) return null
  return { ...(share === undefined ? {} : { fraction: Math.min(1, Math.max(0, share)) }), ...(message ? { message } : {}) }
}

/**
 * Whether a command was asked to finish in its step and went on in the background instead: a message came
 * while it ran (`yielded_to_background`), its time limit was over the cap (`promoted_from_foreground`), it
 * ended in `&` (`auto_backgrounded`), or a build that moves long commands by itself says why (`background_reason`).
 * One started there on purpose isn't: nothing moved.
 */
export function movedToBackground(name: string | undefined, result: unknown): boolean {
  if (name !== 'terminal') return false
  const answer = record(result)
  if (!answer || typeof answer.session_id !== 'string' || !answer.session_id) return false
  return answer.status === 'yielded_to_background' || !!answer.promoted_from_foreground || !!answer.auto_backgrounded || !!answer.background_reason
}
