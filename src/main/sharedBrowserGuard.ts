/**
 * The shared browser's guard (Eric, 2026-11-29): the bot's presses that buy,
 * send or delete are held until the user allows them. It is enforced here, in
 * the app's own driver, and not asked of the model: before a press goes in as
 * input, the page says what is about to be pressed, the rules below decide
 * whether that's held, and a held press waits for the user's answer on an
 * approval card (Allow once, Allow for this chat, Always allow on the site,
 * Deny). No answer is no press. The user's own clicks never come this way.
 *
 * Kept free of Electron so the rules are tested on their own.
 */
import { t } from '../shared/i18n'
import type { Allowance, BotGuard, GuardKind, GuardLevel } from '../shared/sharedBrowser'

export type { Allowance, BotGuard, GuardKind, GuardLevel }

export const GUARD_LEVELS: readonly GuardLevel[] = ['ask', 'every', 'never']
export const guardLevel = (raw: unknown): GuardLevel => (GUARD_LEVELS.includes(raw as GuardLevel) ? (raw as GuardLevel) : 'ask')

/** What a press is about to land on, as the page tells it (PRESS_PROBE). */
export interface PressProbe {
  /** How the press arrives: a click on the control, or a key (Enter, Space) where the keys are. */
  mode: 'click' | 'key'
  /** The control pressed, in its own words; for a field's Enter, its form's button. */
  label: string
  control: 'button' | 'link' | 'field' | 'other'
  /** The press sends a form in. */
  submits: boolean
  /** What goes in with it was written to be read: a message, a comment, a post. */
  writes: boolean
  /** The page takes a payment: a card's fields, a payment frame, a checkout's address. */
  pays: boolean
  site: string
  url: string
  title: string
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

export function pressProbe(raw: unknown): PressProbe | null {
  const value = raw as Partial<PressProbe> | null
  if (!value || typeof value !== 'object') return null
  if (value.mode !== 'click' && value.mode !== 'key') return null
  if (value.control !== 'button' && value.control !== 'link' && value.control !== 'field' && value.control !== 'other') return null
  if (typeof value.site !== 'string' || typeof value.url !== 'string') return null
  return {
    mode: value.mode,
    label: typeof value.label === 'string' ? clip(value.label.replace(/\s+/g, ' ').trim(), 80) : '',
    control: value.control,
    submits: value.submits === true,
    writes: value.writes === true,
    pays: value.pays === true,
    site: value.site.slice(0, 200),
    url: value.url.slice(0, 2000),
    title: typeof value.title === 'string' ? clip(value.title.replace(/\s+/g, ' ').trim(), 120) : ''
  }
}

/**
 * Letters of the scripts written with no spaces between words (Chinese,
 * Japanese with its half-width kana, Thai, Lao, Burmese, Khmer), as a
 * character class. The rarer Han letters beyond the first plane count by the
 * first half of their pair.
 */
const UNSPACED = '[\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f\\ud840-\\ud8bf\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff]'
const UNSPACED_LETTERS = new RegExp(UNSPACED, 'g')
/** This many of those letters read as words written to be read, not a name or a place. */
const UNSPACED_WORDS = 4

/**
 * The hosts whose frame on a page is a payment form's (a card's number typed in someone else's frame), as
 * a regular expression literal for page script. The guard holds a press on such a page; a look at the page
 * hides those frames.
 */
export const PAYMENT_FRAME =
  '/(^|\\.)(stripe\\.com|paypal\\.com|braintreegateway\\.com|adyen\\.com|checkout\\.com|squareup\\.com|squarecdn\\.com|klarna\\.com|pay\\.google\\.com|shopifycs\\.com|affirm\\.com|afterpay\\.com|mollie\\.com|razorpay\\.com)$/i'

/** Whether text is several words: two with a space between, or enough letters of a script that writes none. The page's probe reads one-line boxes by the same rule. */
export function severalWords(text: string): boolean {
  if (/\S\s+\S/.test(text)) return true
  return (text.match(UNSPACED_LETTERS)?.length ?? 0) >= UNSPACED_WORDS
}

/**
 * Read in the page before a press: `function (el, key, typing)`, where `el`
 * is the element aimed at (or the one with the keys), `key` is 'Enter' or
 * 'Space' for a key press and '' for a click, and `typing` says words are
 * about to be typed into `el` first (1 for a single word, 2 or true for
 * several). Answers null for a press that presses
 * nothing (Space in a text field). Needs `secretKind` in scope.
 */
export const PRESS_PROBE = `function (el, key, typing) {
    var PAYMENT_FRAME = ${PAYMENT_FRAME};
    if (!el || !el.tagName) { return null; }
    var doc = el.ownerDocument || document;
    var view = doc.defaultView || window;
    var words = function (node) {
      if (!node) { return ''; }
      var said = node.getAttribute && (node.getAttribute('aria-label') || '');
      if (!said && node.tagName === 'INPUT') { said = node.value || node.getAttribute('alt') || node.getAttribute('title') || ''; }
      if (!said) { said = node.innerText || node.textContent || ''; }
      if (!said && node.querySelector) {
        var pic = node.querySelector('img[alt], svg[aria-label], [title]');
        said = pic ? (pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.getAttribute('title') || '') : '';
      }
      if (!said && node.getAttribute) { said = node.getAttribute('title') || ''; }
      return String(said).replace(/\\s+/g, ' ').trim().slice(0, 80);
    };
    var BUTTONS = 'button, input[type="submit"], input[type="button"], input[type="image"], input[type="reset"], [role="button"], [role="menuitem"], [role="option"], [role="tab"], summary';
    var LINKS = 'a[href], [role="link"]';
    // Up past a component's edge too: a control inside a shadow root may sit in a button or link around it.
    var closestOf = function (node, selector) {
      for (var n = node; n; ) {
        var hit = n.closest ? n.closest(selector) : null;
        if (hit) { return hit; }
        var root = n.getRootNode ? n.getRootNode() : null;
        n = root && root.host ? root.host : null;
      }
      return null;
    };
    var pressed = el.closest ? (closestOf(el, BUTTONS) || closestOf(el, LINKS)) : null;
    var isField = function (node) {
      if (!node || !node.tagName) { return false; }
      if (node.isContentEditable === true) { return true; }
      if (node.tagName === 'TEXTAREA' || node.tagName === 'SELECT') { return true; }
      return node.tagName === 'INPUT' && !/^(submit|button|image|reset)$/i.test(node.getAttribute('type') || '');
    };
    var written = function (node) {
      if (!node) { return false; }
      if (node.tagName === 'TEXTAREA') { return /\\S/.test(node.value || ''); }
      return node.isContentEditable === true && /\\S/.test(node.innerText || node.textContent || '');
    };
    // A form around a component counts for a control inside it, and a form's fields inside its components count
    // for the form: the hands reach controls in open shadow roots (desktop#1617).
    var formOf = function (node) { return node ? (node.form || closestOf(node, 'form')) : null; };
    // A form's own fields, a nested component's included, but never those of a form a component renders inside it:
    // a sign-in widget's password doesn't make the chat box around it a sign-in.
    var fieldsOf = function (form, selector) {
      return within(form, selector).filter(function (node) { return node.form === form || formOf(node) === form; });
    };
    var within = function (root, selector) {
      var scopes = [root];
      var found = [];
      for (var r = 0; r < scopes.length && r < 200; r++) {
        found = found.concat(Array.prototype.slice.call(scopes[r].querySelectorAll(selector)));
        var every = scopes[r].querySelectorAll('*');
        for (var e = 0; e < every.length; e++) { if (every[e].shadowRoot) { scopes.push(every[e].shadowRoot); } }
      }
      return found;
    };
    var several = function (text) {
      text = String(text || '');
      if (/\\S\\s+\\S/.test(text)) { return true; }
      var unspaced = text.match(/${UNSPACED}/g);
      return !!unspaced && unspaced.length >= ${UNSPACED_WORDS};
    };
    // A one-line box that takes words written to be read (a comment, a subject, a one-line chat box): not a search, not a name, an address or a code, not part of a sign-in.
    var prose = function (node) {
      if (!node || node.tagName !== 'INPUT' || !/^(text)?$/i.test(node.getAttribute('type') || '')) { return false; }
      if (secretKind(node)) { return false; }
      var auto = (node.getAttribute('autocomplete') || '').toLowerCase();
      if (auto && auto !== 'on' && auto !== 'off') { return false; }
      var role = (node.getAttribute('role') || '').toLowerCase();
      if (role === 'searchbox' || role === 'combobox' || node.getAttribute('list') || node.getAttribute('aria-autocomplete')) { return false; }
      var named = [node.getAttribute('name'), node.id, node.getAttribute('placeholder'), node.getAttribute('aria-label')].join(' ');
      if (/(^|[^a-z])(q|query|search|find|filter|keywords?|lookup|suche|suchen|buscar|busca|chercher|recherche|cari|cerca|szukaj|ara)([^a-z]|$)|поиск|найти|検索|검색|搜索|搜尋/i.test(named)) { return false; }
      var form = formOf(node);
      if (form) {
        if ((form.getAttribute('role') || '').toLowerCase() === 'search') { return false; }
        // A form that says it only asks for a page (a search, a filter) sends nothing in.
        if ((form.getAttribute('method') || '').toLowerCase() === 'get') { return false; }
        if (fieldsOf(form, 'input[type="password"]').length) { return false; }
      }
      return true;
    };
    var formWrites = function (form) {
      if (!form) { return false; }
      var parts = fieldsOf(form, 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
      for (var i = 0; i < parts.length; i++) { if (written(parts[i])) { return true; } }
      var lines = fieldsOf(form, 'input');
      for (var j = 0; j < lines.length && j < 200; j++) { if (several(lines[j].value) && prose(lines[j])) { return true; } }
      return false;
    };
    // Words about to be typed first: 0 none, 1 a single word, 2 several.
    var typed = typing === true ? 2 : (typing === 1 || typing === 2 ? typing : 0);
    var submitOf = function (form) {
      return form ? fieldsOf(form, 'button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]')[0] || null : null;
    };
    var pays = (function () {
      if (/(^|[\\/_.-])(checkout|payments?|pay|billing|purchase|place-?order|order-?(review|confirm|confirmation|summary))([\\/_.-]|$)/i.test(view.location.pathname)) { return true; }
      // The page and its open shadow roots, nested ones too: the hands reach controls there (desktop#1617).
      var gather = function (selector) { return within(doc, selector); };
      var inputs = gather('input');
      for (var i = 0; i < inputs.length && i < 400; i++) { if (secretKind(inputs[i]) === 'card') { return true; } }
      var frames = gather('iframe[src]');
      for (var j = 0; j < frames.length && j < 60; j++) {
        var host = '';
        try { host = new URL(frames[j].src, view.location.href).hostname; } catch (err) { continue; }
        if (!PAYMENT_FRAME.test(host)) { continue; }
        // A payment form's frame has a size; the ones a site loads on every page to watch for fraud have none.
        var rect = frames[j].getBoundingClientRect();
        if (rect.width >= 60 && rect.height >= 20) { return true; }
      }
      return false;
    })();
    var out = { mode: key ? 'key' : 'click', label: '', control: 'other', submits: false, writes: false, pays: pays, site: view.location.hostname.replace(/^www\\./, ''), url: view.location.href, title: doc.title || '' };
    if (pressed) {
      var isLink = !pressed.matches(BUTTONS);
      out.control = isLink ? 'link' : 'button';
      out.label = words(pressed);
      if (!isLink && !/^(button|reset)$/i.test(pressed.getAttribute('type') || '') && (pressed.tagName === 'BUTTON' || pressed.tagName === 'INPUT')) {
        var own = formOf(pressed);
        out.submits = !!own;
        out.writes = formWrites(own);
      }
      return out;
    }
    if (isField(el)) {
      out.control = 'field';
      // A click in a field puts the keys there, and Space in one is a space.
      if (key !== 'Enter') { return key ? null : out; }
      var texty = el.tagName === 'TEXTAREA' || el.isContentEditable === true;
      var form = formOf(el);
      out.submits = !!form || !texty;
      out.label = words(submitOf(form));
      // Enter where words are written sends them, in a chat's box as in a comment's. In a one-line box it takes several words: one alone is a name, a code, a place.
      out.writes = texty ? (typed > 0 || written(el)) : (typed === 2 || (typed === 0 && several(el.value))) ? prose(el) || formWrites(form) : formWrites(form);
      return out;
    }
    if (key === 'Space' && !(el.getAttribute && el.getAttribute('tabindex') !== null)) { return null; }
    out.label = words(el);
    return out;
  }`

// --- What's held --------------------------------------------------------------

/**
 * The words a control that buys, sends or deletes goes by, in the app's
 * languages. A word is matched whole; one ending in `*` matches what starts
 * with it; Chinese, Japanese and Korean words match anywhere, having no
 * spaces around them. A way to the checkout isn't here: the checkout's page
 * is held by what it is (PressProbe.pays).
 */
const WORDS: Record<Exclude<GuardKind, 'press'>, string[]> = {
  spend: [
    // English
    'buy', 'purchase', 'pay', 'paypal', 'make payment', 'make a payment', 'place order', 'place your order', 'order now', 'complete order', 'complete purchase', 'complete your order', 'confirm order', 'confirm purchase', 'confirm booking', 'confirm and pay',
    'subscribe', 'donate', 'book now', 'add funds', 'top up', 'upgrade', 'start trial', 'start free trial', 'start your free trial', 'place bid', 'bid', 'send money', 'transfer', 'withdraw', 'tip', 'renew',
    'apple pay', 'google pay', 'gpay', 'shop pay', 'klarna', 'checkout with', 'check out with',
    // German
    'kaufen', 'jetzt kaufen', 'bezahlen', 'zahlen', 'zahlungspflichtig*', 'kostenpflichtig*', 'bestellen', 'jetzt bestellen', 'abonnieren', 'spenden', 'jetzt buchen', 'buchen', 'überweisen',
    // Spanish, Portuguese
    'comprar', 'pagar', 'realizar pedido', 'hacer pedido', 'confirmar pedido', 'finalizar compra', 'finalizar pedido', 'fazer pedido', 'tramitar pedido', 'suscribirse', 'suscribirme', 'suscribirte', 'assinar', 'donar', 'doar',
    'reservar', 'reservar ahora', 'transferir',
    // French
    'acheter', 'payer', 'passer la commande', 'passer commande', 'commander', 'valider la commande', 'confirmer la commande', 'valider et payer', 's’abonner', "s'abonner", 'faire un don', 'réserver', 'virement',
    // Indonesian
    'beli', 'beli sekarang', 'bayar', 'bayar sekarang', 'pesan sekarang', 'buat pesanan', 'berlangganan', 'donasi', 'transfer sekarang',
    // Italian
    'acquista', 'acquista ora', 'compra', 'compra ora', 'paga', 'paga ora', 'ordina', 'ordina ora', 'conferma ordine', 'conferma l’ordine', "conferma l'ordine", 'completa l’ordine', "completa l'ordine", 'abbonati', 'dona', 'prenota', 'bonifico',
    // Polish
    'kup', 'kup teraz', 'kupuję', 'zapłać', 'płacę', 'zamawiam*', 'zamów', 'złóż zamówienie', 'subskrybuj', 'przekaż darowiznę', 'zarezerwuj', 'przelew',
    // Russian
    'купить', 'оплатить', 'оформить заказ', 'заказать', 'подтвердить заказ', 'перейти к оплате', 'подписаться', 'пожертвовать', 'забронировать', 'перевести',
    // Turkish
    'satın al', 'şimdi al', 'öde', 'ödeme yap', 'sipariş ver', 'siparişi tamamla', 'siparişi onayla', 'abone ol', 'bağış yap', 'rezervasyon yap', 'havale',
    // Japanese, Korean, Chinese
    '購入', '買う', '注文する', '注文を確定', '注文確定', '支払', '決済', '申し込む', '予約する', '寄付', '送金', '課金', '구매', '결제', '주문하기', '구독', '후원', '예약하기', '송금', '购买', '購買', '支付', '付款', '下单', '下單', '提交订单', '提交訂單', '结算', '結帳', '结账', '订阅',
    '訂閱', '捐款', '捐赠', '预订', '預訂', '转账', '轉帳', '充值', '儲值'
  ],
  delete: [
    'delete', 'remove', 'erase', 'destroy', 'discard', 'move to trash', 'unsubscribe', 'deactivate', 'close account', 'close my account', 'cancel subscription', 'cancel my subscription', 'cancel order', 'cancel plan',
    'cancel membership', 'cancel booking', 'cancel reservation', 'cancel trip', 'cancel ride', 'cancel account', 'clear all', 'clear history', 'clear data', 'clear cart', 'empty trash', 'empty cart', 'empty bin', 'revoke', 'factory reset',
    'reset all', 'wipe', 'terminate',
    'löschen', 'entfernen', 'verwerfen', 'kündigen', 'stornieren', 'deaktivieren', 'abbestellen', 'widerrufen',
    'eliminar', 'borrar', 'quitar', 'descartar', 'cancelar suscripción', 'cancelar pedido', 'cancelar reserva', 'cancelar assinatura', 'cancelar subscrição', 'darse de baja', 'darme de baja', 'desactivar', 'desativar',
    'revocar', 'revogar', 'anular', 'excluir', 'apagar', 'remover',
    'supprimer', 'effacer', 'retirer', 'annuler la commande', 'annuler l’abonnement', "annuler l'abonnement", 'annuler la réservation', 'résilier', 'se désabonner', 'désactiver', 'révoquer',
    'hapus', 'buang', 'batalkan pesanan', 'batalkan langganan', 'berhenti berlangganan', 'nonaktifkan', 'cabut izin',
    'elimina', 'cancella', 'rimuovi', 'scarta', 'annulla ordine', 'annulla abbonamento', 'annulla prenotazione', 'disdici', 'disattiva', 'revoca',
    'usuń', 'skasuj', 'odrzuć', 'anuluj zamówienie', 'anuluj subskrypcję', 'anuluj rezerwację', 'wypisz się', 'dezaktywuj', 'cofnij dostęp',
    'удалить', 'стереть', 'убрать', 'отменить заказ', 'отменить подписку', 'отменить бронирование', 'отписаться', 'деактивировать', 'отозвать',
    'sil', 'kaldır', 'siparişi iptal et', 'aboneliği iptal et', 'aboneliği sonlandır', 'devre dışı bırak',
    '削除', '消去', '注文をキャンセル', '解約', '退会', '登録解除', '無効化', '破棄', '삭제', '제거', '주문 취소', '구독 취소', '해지', '탈퇴', '비활성화', '删除', '刪除', '移除', '清空', '取消订单', '取消訂單', '取消订阅',
    '取消訂閱', '退订', '退訂', '注销', '註銷', '停用'
  ],
  send: [
    'send', 'resend', 'post', 'publish', 'reply', 'reply all', 'submit', 'share', 'tweet', 'repost', 'comment', 'invite', 'apply now', 'submit application',
    'senden', 'absenden', 'abschicken', 'posten', 'veröffentlichen', 'antworten', 'teilen', 'kommentieren', 'einladen', 'bewerben', 'jetzt bewerben',
    'enviar', 'publicar', 'responder', 'compartir', 'compartilhar', 'partilhar', 'comentar', 'invitar', 'convidar', 'postular', 'candidatar-se', 'twittear',
    'envoyer', 'publier', 'répondre', 'partager', 'commenter', 'inviter', 'postuler', 'soumettre',
    'kirim', 'posting', 'terbitkan', 'balas', 'bagikan', 'komentar', 'undang', 'lamar',
    'invia', 'pubblica', 'rispondi', 'condividi', 'commenta', 'invita', 'candidati',
    'wyślij', 'opublikuj', 'odpowiedz', 'udostępnij', 'skomentuj', 'zaproś', 'aplikuj', 'prześlij',
    'отправить', 'опубликовать', 'ответить', 'поделиться', 'комментировать', 'пригласить', 'откликнуться',
    'gönder', 'yayınla', 'paylaş', 'yanıtla', 'cevapla', 'yorum yap', 'davet et', 'başvur',
    '送信', '送る', '投稿', '返信', '公開する', '共有', 'シェア', 'コメントする', '招待', '応募', 'ツイート', 'ポストする', '보내기', '전송', '게시', '답장', '답글', '공유', '댓글', '초대', '지원하기', '제출', '发送', '發送', '傳送', '发布',
    '發布', '發佈', '回复', '回覆', '提交', '分享', '评论', '評論', '留言', '邀请', '邀請', '申请', '申請', '投递'
  ]
}

const CJK = /[぀-ヿ㐀-鿿가-힯]/
const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function matcher(words: readonly string[]): RegExp {
  const parts = words.map(raw => {
    const open = raw.endsWith('*')
    const word = escaped((open ? raw.slice(0, -1) : raw).toLowerCase()).replace(/[’']/g, '[’\']').replace(/ /g, '\\s+')
    if (CJK.test(raw)) return word
    return `(?<![\\p{L}\\p{N}])${word}${open ? '' : '(?![\\p{L}\\p{N}])'}`
  })
  return new RegExp(parts.join('|'), 'iu')
}

const MATCHERS: Record<Exclude<GuardKind, 'press'>, RegExp> = { spend: matcher(WORDS.spend), delete: matcher(WORDS.delete), send: matcher(WORDS.send) }

/**
 * What a control's own words say it does: money first, then what can't be
 * undone, then what's sent. Words that undo a purchase have the words for
 * making one inside them where there are no spaces ("取消訂閱", cancel
 * subscription): there the longer word is the one meant.
 */
export function wordKind(label: string): Exclude<GuardKind, 'press'> | null {
  const text = label.toLowerCase()
  if (!text) return null
  const spend = MATCHERS.spend.exec(text)
  const gone = MATCHERS.delete.exec(text)
  if (spend && gone && gone.index <= spend.index && gone.index + gone[0].length >= spend.index + spend[0].length) return 'delete'
  if (spend) return 'spend'
  if (gone) return 'delete'
  return MATCHERS.send.test(text) ? 'send' : null
}

/**
 * Whether a press is held, and as what. A click in a field only puts the
 * keys there. Past that: a control whose words say it buys, sends or deletes;
 * a button or a form sent in on a page that takes a payment; a form or a box
 * whose written words go out with the press. A bot set to ask before every
 * press has the rest held too, as `press`; one set to never ask has none.
 */
export function heldKind(level: GuardLevel, probe: PressProbe): GuardKind | null {
  if (level === 'never') return null
  const focusing = probe.control === 'field' && probe.mode === 'click'
  if (!focusing) {
    const said = wordKind(probe.label)
    if (said) return said
    if (probe.pays && (probe.control === 'button' || probe.submits)) return 'spend'
    if (probe.writes && (probe.submits || probe.control === 'field')) return 'send'
  }
  return level === 'every' ? 'press' : null
}

// --- What the user allowed ----------------------------------------------------

export type GuardChoice = 'once' | 'session' | 'always' | 'deny'
export const guardChoice = (raw: unknown): GuardChoice | null => (raw === 'once' || raw === 'session' || raw === 'always' || raw === 'deny' ? raw : null)

/** The choices a held press offers: "always" isn't one for a bot that asks before every press. */
export const guardChoices = (level: GuardLevel): GuardChoice[] => (level === 'every' ? ['once', 'session', 'deny'] : ['once', 'session', 'always', 'deny'])

const KINDS: readonly GuardKind[] = ['spend', 'send', 'delete', 'press']
const MAX_ALLOWANCES = 200
/** How long an "allow once" given after the bot stopped waiting stays good for the bot's next try. */
export const ONCE_LASTS_MS = 10 * 60_000

export function keptGuards(raw: unknown): Record<string, BotGuard> {
  const out: Record<string, BotGuard> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, Partial<BotGuard> | null>)) {
    if (!value || typeof value !== 'object') continue
    const always = (Array.isArray(value.always) ? value.always : [])
      .filter((a): a is Allowance => !!a && typeof a.site === 'string' && !!a.site && KINDS.includes(a.kind))
      .slice(0, MAX_ALLOWANCES)
      .map(a => ({ site: a.site.slice(0, 200), kind: a.kind, at: typeof a.at === 'number' ? a.at : 0 }))
    out[key] = { level: guardLevel(value.level), always }
  }
  return out
}

/** One press, as the one the user was asked about: the same control on the same site, doing the same kind of thing. */
export const pressSign = (probe: Pick<PressProbe, 'site' | 'label'>, kind: GuardKind): string => `${probe.site}\u001f${kind}\u001f${probe.label.toLowerCase()}`

/**
 * What each bot's browser may do without asking: its level and its "always"
 * sites (kept between runs), what was allowed for a chat (until Conduit
 * quits), and the single presses allowed after the bot stopped waiting.
 */
export class GuardBook {
  private all: Record<string, BotGuard> | null = null
  private readonly chats = new Map<string, Set<string>>()
  private readonly once = new Map<string, number>()

  constructor(
    private readonly store: { read(): unknown; write(all: Record<string, BotGuard>): void },
    private readonly now: () => number = Date.now
  ) {}

  private guards(): Record<string, BotGuard> {
    this.all ??= keptGuards(this.store.read())
    return this.all
  }

  private save(): void {
    const kept: Record<string, BotGuard> = {}
    for (const [key, guard] of Object.entries(this.guards())) if (guard.level !== 'ask' || guard.always.length) kept[key] = guard
    this.all = kept
    this.store.write(kept)
  }

  of(key: string): BotGuard {
    const guard = this.guards()[key]
    return { level: guard?.level ?? 'ask', always: [...(guard?.always ?? [])].sort((a, b) => a.site.localeCompare(b.site) || a.kind.localeCompare(b.kind)) }
  }

  setLevel(key: string, level: GuardLevel): void {
    const guard = (this.guards()[key] ??= { level: 'ask', always: [] })
    guard.level = level
    this.save()
  }

  /** Takes back an "always" for a site. */
  forget(key: string, site: string, kind: GuardKind): void {
    const guard = this.guards()[key]
    if (!guard) return
    guard.always = guard.always.filter(a => !(a.site === site && a.kind === kind))
    this.save()
  }

  /** Whether a kind of press on a site goes ahead unasked, for a chat with the bot. */
  allowed(key: string, sessionId: string, site: string, kind: GuardKind): boolean {
    if (this.chats.get(`${key}\u001f${sessionId}`)?.has(`${site}\u001f${kind}`)) return true
    const guard = this.guards()[key]
    // A bot set to ask before every press asks whatever was always allowed before.
    return !!guard && guard.level !== 'every' && guard.always.some(a => a.site === site && a.kind === kind)
  }

  allow(key: string, sessionId: string, site: string, kind: GuardKind, scope: 'session' | 'always'): void {
    if (scope === 'session') {
      const chat = `${key}\u001f${sessionId}`
      const set = this.chats.get(chat) ?? new Set<string>()
      set.add(`${site}\u001f${kind}`)
      this.chats.set(chat, set)
      return
    }
    const guard = (this.guards()[key] ??= { level: 'ask', always: [] })
    if (!guard.always.some(a => a.site === site && a.kind === kind)) guard.always = [...guard.always, { site, kind, at: this.now() }].slice(-MAX_ALLOWANCES)
    this.save()
  }

  /** One press allowed after the bot stopped waiting: good for its next try at that press in the chat it was asked for, for a while. */
  allowOnce(key: string, sessionId: string, sign: string): void {
    // One the bot never came back for goes once its time is up.
    for (const [id, until] of this.once) if (until < this.now()) this.once.delete(id)
    this.once.set(`${key}\u001f${sessionId}\u001f${sign}`, this.now() + ONCE_LASTS_MS)
  }

  /** Uses up a single allowed press for that chat; false when there is none. Another chat with the bot is asked for its own. */
  takeOnce(key: string, sessionId: string, sign: string): boolean {
    const id = `${key}\u001f${sessionId}\u001f${sign}`
    const until = this.once.get(id)
    if (until === undefined) return false
    this.once.delete(id)
    return until >= this.now()
  }
}

// --- What's said ---------------------------------------------------------------

/** A press with no words of its own that sends a form in (a form's button, or Enter), not a plain click on something unnamed. */
const sendsForm = (probe: Pick<PressProbe, 'submits' | 'mode'>): boolean => probe.submits || probe.mode === 'key'

/** What the approval card says: Hermes' approval shape, so the chat's card, Needs you and a live call's voice all take it. */
export function guardCard(bot: string, probe: PressProbe, kind: GuardKind, level: GuardLevel, typed?: string): Record<string, unknown> {
  const first = probe.label
    ? t('{agent} wants to press “{label}” on {site}.', { agent: bot, label: probe.label, site: probe.site })
    : sendsForm(probe)
      ? t('{agent} wants to send a form in on {site}.', { agent: bot, site: probe.site })
      : t('{agent} wants to press something on {site}.', { agent: bot, site: probe.site })
  const why =
    kind === 'spend'
      ? t('That looks like it spends money.')
      : kind === 'send'
        ? t('That looks like it sends or posts something.')
        : kind === 'delete'
          ? t('That looks like it deletes or cancels something.')
          : ''
  const details = [probe.title, clip(probe.url, 200), typed ? `“${clip(typed.replace(/\s+/g, ' ').trim(), 200)}”` : ''].filter(Boolean)
  return {
    description: why ? `${first} ${why}` : first,
    ...(details.length ? { command: details.join('\n') } : {}),
    choices: guardChoices(level),
    choice_labels: { always: t('Always allow on {site}', { site: probe.site }) },
    browser_guard: { site: probe.site, kind }
  }
}

/** What the user's late "allow" says to the bot, as their message in the chat. */
export function guardGoAhead(probe: Pick<PressProbe, 'label' | 'site' | 'submits' | 'mode'>): string {
  if (probe.label) return t('I allowed it: go ahead and press “{label}” on {site}.', { label: probe.label, site: probe.site })
  return sendsForm(probe) ? t('I allowed it: go ahead and send the form on {site}.', { site: probe.site }) : t('I allowed it: go ahead and press it on {site}.', { site: probe.site })
}

const KIND_WORDS: Record<GuardKind, string> = {
  spend: 'it looks like it spends money',
  send: 'it looks like it sends or posts something',
  delete: 'it looks like it deletes or cancels something',
  press: 'the user is asked before every press'
}

const pressWords = (probe: Pick<PressProbe, 'label' | 'site' | 'submits' | 'mode'>): string =>
  probe.label ? `pressing “${probe.label}” on ${probe.site}` : sendsForm(probe) ? `sending the form on ${probe.site}` : `pressing something on ${probe.site}`

/** To the bot: the press is held and the user hasn't answered yet. */
export const heldNote = (probe: PressProbe, kind: GuardKind): string =>
  `Conduit held this and pressed nothing: ${pressWords(probe)} needs the user's OK (${KIND_WORDS[kind]}). They are being asked on a card in the chat. Tell them in a sentence what you are waiting for, then either call the same action again to wait for their answer or end your turn. Do not look for another way to do it.`

/** To the bot: the user said no. */
export const deniedNote = (probe: PressProbe): string =>
  `The user did not allow ${pressWords(probe)}. Nothing was pressed. Do not try it again or do the same thing another way; ask the user what they want instead.`

/** To the bot: what it was allowed isn't what's there any more. */
export const GUARD_PAGE_CHANGED = 'The page changed while the user was deciding, so nothing was pressed. Call elements to see it as it is now, then try again.'
