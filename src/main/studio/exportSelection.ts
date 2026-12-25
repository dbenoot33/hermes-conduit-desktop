import { t } from '../../shared/i18n'
import type { ExportState } from '../../shared/studio'

type Kind = 'working' | 'approved'
type ExportSource = {
  exportRefusal(kind: Kind, key: string): string | null
  exportCut(kind: Kind, dest: string, key: string): Promise<ExportState>
}

/** Keep the exact displayed cut key across the asynchronous native destination picker. */
export async function requestCutExport(production: ExportSource, kind: Kind, key: string, chooseDestination: () => Promise<string | undefined>) {
  if (typeof key !== 'string' || !key) throw new Error(t('Show the Cut you want to export first.'))
  const refused = production.exportRefusal(kind, key)
  if (refused) throw new Error(refused)
  const path = await chooseDestination()
  if (!path) return null
  return { path, completion: production.exportCut(kind, path, key) }
}
