import { t } from '@shared/i18n'
import { setCronReportsOpenInFull, useCronReportsOpenInFull } from '../state/cronReports'

/** Settings > Chat > Scheduled job reports, after the phone's: every shown report opens in full, on this computer. */
export function CronReportSetting() {
  const open = useCronReportsOpenInFull()
  return (
    <section className="pset-section">
      <h2>{t('Scheduled job reports')}</h2>
      <p className="meta">
        {t('A report a scheduled job shows in a Agent Chat is folded to its first lines until you open it. Turn this on to show every report in full; Show less still folds one.')}
      </p>
      <div className="pset-row" data-setting="chat.cronReportsOpen">
        <span>{t('Open reports in full')}</span>
        <label className="switch-inline">
          <input type="checkbox" role="switch" checked={open} aria-label={t('Open reports in full')} onChange={e => setCronReportsOpenInFull(e.target.checked)} />
        </label>
      </div>
    </section>
  )
}
