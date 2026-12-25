import { t } from '@shared/i18n'
import { setReplyProviderShown, setReplySpeedInComposer, setReplySpeedShown } from '../state/replySpeeds'
import { useReplyProviderShown, useReplySpeedInComposer, useReplySpeedShown } from '../state/useReplySpeeds'

/**
 * Settings > Chat > Reply speed, after the phone's: kept on this computer and off by default. The composer's
 * chip is its own switch (desktop#718, Eric 2026-11-27); either one can be on without the other. Show provider
 * names who an aggregator such as OpenRouter sent each reply to, after its speed: a switch of its own too.
 */
export function ReplySpeedSetting() {
  const shown = useReplySpeedShown()
  const inComposer = useReplySpeedInComposer()
  const providerShown = useReplyProviderShown()
  return (
    <section className="pset-section">
      <h2>{t('Reply speed')}</h2>
      <p className="meta">
        {t(
          "Shows how fast each reply was written, in tokens per second, beside its time. The CollaborativeIA plugin measures it from your provider's token counts and the time the model spent writing, so replies from before plugin 0.204.0 show none."
        )}
      </p>
      <div className="pset-row" data-setting="chat.replySpeed">
        <span>{t('Show reply speed')}</span>
        <label className="switch-inline">
          <input type="checkbox" role="switch" checked={shown} aria-label={t('Show reply speed')} onChange={e => setReplySpeedShown(e.target.checked)} />
        </label>
      </div>
      <div className="pset-row">
        <span>{t('Show reply speed in the composer')}</span>
        <label className="switch-inline">
          <input
            type="checkbox" role="switch"
            checked={inComposer}
            aria-label={t('Show reply speed in the composer')}
            onChange={e => setReplySpeedInComposer(e.target.checked)}
          />
        </label>
      </div>
      <p className="meta">{t("The newest reply's speed, beside the context ring. It dims while the next reply is written.")}</p>
      <div className="pset-row" data-setting="chat.replyProvider">
        <span>{t('Show provider')}</span>
        <label className="switch-inline">
          <input
            type="checkbox" role="switch"
            checked={providerShown}
            aria-label={t('Show provider')}
            onChange={e => setReplyProviderShown(e.target.checked)}
          />
        </label>
      </div>
      <p className="meta">
        {t(
          'When OpenRouter or another service that routes requests picks the provider, names the one that answered each reply, after its speed. Needs a CollaborativeIA plugin update; replies from before it show none.'
        )}
      </p>
    </section>
  )
}
