/**
 * Прогон правил подписи Azericard.
 *
 * ```
 * pnpm sign:check
 * ```
 *
 * Ключи генерируются тут же, боевых не трогает, сети не требует.
 *
 * Зачем он есть. До 27.12.2026 подпись ответа проверялась только в ветке
 * успешного платежа, а ветка возврата снимала оплаченный тариф и подъём, не
 * проверив ничего: адрес колбэка публичный, номер заказа покупатель получает
 * прямо в браузер. Теперь проверка общая для обеих веток — и этот прогон
 * доказывает, что она отличает настоящую подпись от поддельной, а не просто
 * «что-то возвращает».
 */
import * as crypto from 'crypto';

import {
  buildMacSource,
  CALLBACK_MAC_FIELDS,
  callbackSignatureValid,
  normalizePem,
  signWithPrivateKey
} from './azericard-signature';

let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? ' ✔' : ' ✘'} ${name}`);
  if (!ok) {
    console.log(`     ждали:  ${JSON.stringify(expected)}`);
    console.log(`     вышло:  ${JSON.stringify(actual)}`);
  }
}

// --- Пара ключей: наша и чужая -----------------------------------------------
const bank = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: {type: 'spki', format: 'pem'},
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'}
});
const stranger = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: {type: 'spki', format: 'pem'},
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'}
});

/** Ответ колбэка, как его присылает банк. */
const callback = {
  AMOUNT: '55.00',
  TERMINAL: '12345678',
  APPROVAL: '123456',
  RRN: '000111222333',
  INT_REF: 'ABCDEF0123456789'
};

const macSource = buildMacSource(CALLBACK_MAC_FIELDS, callback);
const signedHex = signWithPrivateKey(macSource, bank.privateKey);
const signedBase64 = Buffer.from(signedHex, 'hex').toString('base64');

console.log('=== 1. Исходник MAC собирается по правилу «длина + значение» ===');
check(
  'пять полей подряд',
  macSource,
  `5${callback.AMOUNT}8${callback.TERMINAL}6${callback.APPROVAL}12${callback.RRN}16${callback.INT_REF}`
);
check(
  'пустое значение заменяется дефисом',
  buildMacSource(['A', 'B'], {A: '', B: 'xy'}),
  '-2xy'
);
check(
  'отсутствующее поле — тоже дефис',
  buildMacSource(['A', 'B'], {B: 'xy'}),
  '-2xy'
);

console.log('\n=== 2. Настоящая подпись принимается в обоих видах ===');
check('подпись в hex', callbackSignatureValid(callback, signedHex, bank.publicKey), true);
check('подпись в base64', callbackSignatureValid(callback, signedBase64, bank.publicKey), true);

console.log('\n=== 3. Поддельная подпись НЕ принимается ===');
check(
  'подписано чужим ключом',
  callbackSignatureValid(callback, signWithPrivateKey(macSource, stranger.privateKey), bank.publicKey),
  false
);
check('подписи нет вовсе', callbackSignatureValid(callback, undefined, bank.publicKey), false);
check('подпись пустая', callbackSignatureValid(callback, '', bank.publicKey), false);
check('подпись — мусор', callbackSignatureValid(callback, 'не подпись', bank.publicKey), false);
check(
  'подпись верна, но сумму подменили',
  callbackSignatureValid({...callback, AMOUNT: '1.00'}, signedHex, bank.publicKey),
  false
);
check(
  'подпись верна, но терминал подменили',
  callbackSignatureValid({...callback, TERMINAL: '87654321'}, signedHex, bank.publicKey),
  false
);
check(
  'ключ негодный — подтверждения нет, и бросать не должно',
  callbackSignatureValid(callback, signedHex, 'не ключ'),
  false
);

console.log('\n=== 4. Нападение из аудита (пункт 4) ===');
// Посторонний шлёт `TRTYPE=22 ACTION=0 RC=00 ORDER=<номер>` и ничего больше:
// подписи у него нет, взять её неоткуда. Раньше этого хватало, чтобы снять
// чужой тариф.
check(
  'возврат без подписи не подтверждается',
  callbackSignatureValid({AMOUNT: '', TERMINAL: '', APPROVAL: '', RRN: '', INT_REF: ''}, undefined, bank.publicKey),
  false
);

console.log('\n=== 5. Перевод строки в секрете Firebase ===');
// Секреты хранят `\n` литералом. Без разворачивания ключ не разбирается вовсе,
// и проверка отвечала бы «не подтверждено» на КАЖДОМ настоящем платеже.
const escapedKey = bank.publicKey.replace(/\n/g, '\\n');
check('ключ с литеральным \\n', callbackSignatureValid(callback, signedHex, escapedKey), true);
check('разворачивание возвращает исходный ключ', normalizePem(escapedKey), bank.publicKey);

console.log(failed === 0 ? '\nВСЁ СОШЛОСЬ' : `\nНЕ СОШЛОСЬ: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
