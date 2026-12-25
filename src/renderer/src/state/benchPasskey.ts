import { t } from '../../../shared/i18n'

/** Why a page's passkey sign-in stopped: a web page can go to the user's browser (the bar's button), a host page can't. */
export function benchPasskeyNote(kind: 'host' | 'web' | null): string {
  return kind === 'web'
    ? t('Passkeys can’t open in CollaborativeIA’s browser on this computer. Choose another way to sign in, or open the page in your browser.')
    : t('Passkeys can’t open in CollaborativeIA’s browser on this computer. Choose another way to sign in.')
}
