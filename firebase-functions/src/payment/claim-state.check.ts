/**
 * Прогон правил захвата платежа.
 *
 * ```
 * pnpm claim:check
 * ```
 *
 * Сети и ключей не требует.
 *
 * Проверяется автомат из `claim-state.ts`: кому колбэк банка вправе выдать
 * оплаченное. Ошибка в нём стоит деньгами в обе стороны — посчитай `failed`
 * продолжаемым, и тариф уедет по непрошедшему платежу; посчитай `processing`
 * негодным, и человек останется без оплаченного после первого же обрыва.
 */
import {claimStateFor, grantAlreadyHappened} from './claim-state';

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

console.log('=== 1. Четыре исхода ===');
check('ждёт оплаты — захватываем', claimStateFor('awaiting_payment'), 'claimed');
check('уже в работе — доводим', claimStateFor('processing'), 'resume');
check('завершён — ничего не трогаем', claimStateFor('completed'), 'already');

console.log('\n=== 2. Всё прочее — негодно, выдавать нечего ===');
// ⚠️ Список продолжаемых ЗАКРЫТЫЙ. Эти статусы встречаются в боевой базе: на
// 24.12.2026 из 56 платежей 25 были `expired` и 14 `failed`.
for (const status of [
  'failed',
  'expired',
  'cancelled',
  'reversed',
  'amount_mismatch'
]) {
  check(`статус «${status}»`, claimStateFor(status), 'stale');
}

console.log('\n=== 3. Неизвестное и пустое — тоже негодно ===');
// Главное свойство автомата: он отказывает по умолчанию. Появится завтра новый
// статус — колбэк не выдаст по нему ничего, пока это не разрешат осознанно.
check('статус, которого мы не придумали', claimStateFor('какой-то-новый'), 'stale');
check('поля статуса нет вовсе', claimStateFor(undefined), 'stale');
check('статус пустой строкой', claimStateFor(''), 'stale');
check('статус не строка', claimStateFor(42), 'stale');
check('статус null', claimStateFor(null), 'stale');

console.log('\n=== 4. След выдачи ===');
// ⚠️ Признак — именно СЛЕД, а не отметка «применено»: отметку ставят последней
// записью, и обрыв между выдачей и ею оставил бы выданное без признака.
check('дата окончания тарифа — выдача была', grantAlreadyHappened({expiryDate: '2027-01-10'}), true);
check('дата подъёма — выдача была', grantAlreadyHappened({boostedAt: '2026-12-27T10:00:00.000Z'}), true);
check('ничего из этого — выдачи не было', grantAlreadyHappened({status: 'processing'}), false);
check('пустая запись', grantAlreadyHappened({}), false);
check(
  'пустые строки следом не считаются',
  grantAlreadyHappened({expiryDate: '', boostedAt: ''}),
  false
);

console.log('\n=== 5. Нападение и обрыв — что к чему приводит ===');
// Два одновременных POST: первый захватывает, второй видит `processing`.
check('первый вызов', claimStateFor('awaiting_payment'), 'claimed');
check('второй вызов в ту же секунду', claimStateFor('processing'), 'resume');
// А у второго выдача ещё не записала след — значит он доведёт её до конца, и
// это верно: иначе человек остался бы без оплаченного.
check('второму есть что доводить', grantAlreadyHappened({status: 'processing'}), false);
// Если же первый успел выдать и умер до итоговой записи — второй это увидит и
// повторно начислять не станет.
check(
  'второй НЕ начислит повторно, если след уже есть',
  grantAlreadyHappened({status: 'processing', expiryDate: '2027-01-10'}),
  true
);

console.log(failed === 0 ? '\nВСЁ СОШЛОСЬ' : `\nНЕ СОШЛОСЬ: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
