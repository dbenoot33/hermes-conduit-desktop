export const COMMITS: string
export const COPY: string
export function rawAt(ref: string): string
export function check(
  local: Buffer,
  get?: (url: string) => Promise<Buffer | null>
): Promise<{ level: 'ok' | 'warning' | 'error'; text: string }>
