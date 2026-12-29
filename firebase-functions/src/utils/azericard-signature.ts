/**
 * Подписи Azericard: как мы подписываем запрос и как проверяем ответ.
 *
 * ## Зачем отдельным модулем
 *
 * Вынесено из `payment/azericard.ts` 27.12.2026, и причина не в чистоте.
 * Подпись ответа проверялась **только в ветке успешного платежа**, а ветка
 * возврата (`TRTYPE=22`) уходила из функции своим `return` до неё — и снимала
 * оплаченный тариф или подъём, ничего не проверив. Адрес колбэка публичный,
 * входа не требует, а номер заказа покупатель получает прямо в браузер.
 *
 * Пока проверка жила внутри одной ветки, повторить её во второй было некому.
 * Здесь она общая, не зависит ни от Firebase, ни от сети — и потому её можно
 * ПРОВЕРИТЬ прогоном (`pnpm sign:check`), а не глазами. У функций прогона
 * проверок нет вовсе (аудит 2026-12-24, пункт 35), так что это единственный
 * доступный способ доказать, что подпись работает.
 */
import * as crypto from 'crypto';

/**
 * Исходник MAC: для каждого поля «длина + значение», пустое значение — дефис.
 * По документации Azericard, пример `auth-fin-RSA.php`.
 */
export function buildMacSource(fields: string[], params: Record<string, string>): string {
  return fields
    .map((field) => {
      const value = params[field] ?? '';
      return value === '' ? '-' : `${value.length}${value}`;
    })
    .join('');
}

/** Секреты Firebase хранят перевод строки как литерал `\n` — возвращаем настоящий. */
export function normalizePem(pem: string): string {
  return pem.replace(/\\n/g, '\n');
}

/** Наша подпись под запросом на оплату. */
export function signWithPrivateKey(macSource: string, privateKeyPem: string): string {
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(macSource, 'utf8');
  return sign.sign(normalizePem(privateKeyPem), 'hex');
}

function verifyWithPublicKey(
  fields: string[],
  params: Record<string, string>,
  psign: string,
  publicKeyPem: string
): boolean {
  try {
    const macSource = buildMacSource(fields, params);
    const verify = crypto.createVerify('RSA-SHA256');
    verify.update(macSource, 'utf8');
    return verify.verify(normalizePem(publicKeyPem), psign, 'hex');
  } catch {
    // Негодный ключ, негодная подпись, негодная кодировка — всё это «не
    // подтверждено». Бросать отсюда нельзя: колбэк ответил бы пятисотой, и
    // платёж навсегда остался бы в `awaiting_payment`.
    return false;
  }
}

/** Поля, которыми банк подписывает ответ колбэка. */
export const CALLBACK_MAC_FIELDS = ['AMOUNT', 'TERMINAL', 'APPROVAL', 'RRN', 'INT_REF'];

/**
 * Подтверждена ли подпись банка под ответом колбэка.
 *
 * ⚠️ Пробуется hex, затем base64: в каком виде банк присылает `P_SIGN`, нами НЕ
 * выяснено живьём. Разница между видами — это разница между «подпись верна» и
 * «подпись поддельна», так что проверить оба дешевле, чем угадать неверно.
 *
 * ⚠️ Пустая подпись — это НЕ подтверждение. Отдельной строкой, потому что
 * `verify.verify(key, '', 'hex')` на пустой строке может и не бросить.
 */
export function callbackSignatureValid(
  params: Record<string, string>,
  psign: string | undefined,
  publicKeyPem: string
): boolean {
  if (!psign) return false;

  if (verifyWithPublicKey(CALLBACK_MAC_FIELDS, params, psign, publicKeyPem)) return true;

  try {
    const asHex = Buffer.from(psign, 'base64').toString('hex');
    return verifyWithPublicKey(CALLBACK_MAC_FIELDS, params, asHex, publicKeyPem);
  } catch {
    return false; // не base64 — значит и вторая попытка не состоялась
  }
}
