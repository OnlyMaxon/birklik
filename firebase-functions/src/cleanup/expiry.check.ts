/**
 * Прогон правила «истёк ли платный тариф».
 *
 * ```
 * pnpm expiry:check
 * ```
 *
 * Сети и ключей не требует.
 *
 * ## Что именно проверяется
 *
 * Правило существует в проекте ДВУМЯ копиями, и до 27.12.2026 они не сходились:
 *
 * - запрос уборки `cleanupExpiredPremium` сравнивал дату окончания со **строкой
 *   полного момента** (`new Date().toISOString()`) — и короткая дата
 *   `'2026-12-24'` оказывалась меньше `'2026-12-24T03:00:00.000Z'`, то есть
 *   объявление снималось с витрины в своё последнее оплаченное утро;
 * - `isTierExpired` в `boost/daily-boosts.ts` короткую дату дотягивает до конца
 *   дня и считает последний день действующим.
 *
 * То есть ночной расход подъёмов считал тариф живым, а уборка его уже скрыла.
 * Человек терял день из каждого оплаченного срока.
 *
 * Здесь обе копии вычисляются рядом и сверяются между собой на всех видах
 * хранения, какие есть в боевой базе. Пока они согласны — починка держит.
 *
 * ⚠️ Почему копии вообще две: подмодуль `core` в сборку функций не тянут, и
 * правило из `core/src/utils/premium-helper.ts` переписано здесь руками. Это
 * пункт 32 аудита, он отдельный.
 */

/**
 * Как решает ЗАПРОС УБОРКИ: сравнение строк с датой без времени.
 * Повторяет `.where('premiumExpiresAt', '<', today)` — Firestore сравнивает
 * строки лексикографически, ровно как `<` в JavaScript.
 */
function expiredByCleanupQuery(stored: string, todayIso: string): boolean {
  return stored < todayIso;
}

/**
 * Как решает ПРАВИЛО ТАРИФА: короткая дата дотягивается до конца дня.
 * Дословно повторяет `isTierExpired` из `boost/daily-boosts.ts` и
 * `expiryTimestamp` из ядра.
 */
function expiredByTierRule(stored: string, nowMs: number): boolean {
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(stored) ? `${stored}T23:59:59.999Z` : stored;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) || parsed.getTime() <= nowMs;
}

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

/** Задача идёт в 03:00 UTC — это 07:00 по Баку. Тот самый час. */
const runAt = (day: string) => new Date(`${day}T03:00:00.000Z`);

console.log('=== 1. Короткая дата (её пишет applyPaidTier после оплаты) ===');
{
  const stored = '2026-12-24';

  const onExpiryDay = runAt('2026-12-24');
  check(
    'в последний оплаченный день НЕ истёк (запрос уборки)',
    expiredByCleanupQuery(stored, onExpiryDay.toISOString().slice(0, 10)),
    false
  );
  check(
    'в последний оплаченный день НЕ истёк (правило тарифа)',
    expiredByTierRule(stored, onExpiryDay.getTime()),
    false
  );

  const nextDay = runAt('2026-12-25');
  check(
    'на следующий день истёк (запрос уборки)',
    expiredByCleanupQuery(stored, nextDay.toISOString().slice(0, 10)),
    true
  );
  check(
    'на следующий день истёк (правило тарифа)',
    expiredByTierRule(stored, nextDay.getTime()),
    true
  );
}

console.log('\n=== 2. Полный момент (его пишет редактор модератора) ===');
{
  // 19:59:59Z = 23:59:59 по Баку: конец суток в здешнем времени.
  const stored = '2026-12-28T19:59:59.000Z';

  const onExpiryDay = runAt('2026-12-28');
  check(
    'в последний день НЕ истёк (запрос уборки)',
    expiredByCleanupQuery(stored, onExpiryDay.toISOString().slice(0, 10)),
    false
  );
  check(
    'в последний день НЕ истёк (правило тарифа)',
    expiredByTierRule(stored, onExpiryDay.getTime()),
    false
  );

  const nextDay = runAt('2026-12-29');
  check(
    'на следующий день истёк (запрос уборки)',
    expiredByCleanupQuery(stored, nextDay.toISOString().slice(0, 10)),
    true
  );
  check(
    'на следующий день истёк (правило тарифа)',
    expiredByTierRule(stored, nextDay.getTime()),
    true
  );
}

console.log('\n=== 3. Прежнее поведение — для памяти, почему это чинили ===');
{
  const stored = '2026-12-24';
  const brokenCutoff = runAt('2026-12-24').toISOString(); // полный момент, как было
  check(
    'со СТАРЫМ сравнением последний оплаченный день считался истёкшим',
    expiredByCleanupQuery(stored, brokenCutoff),
    true
  );
}

console.log('\n=== 4. Уборка НИКОГДА не бежит впереди правила тарифа ===');
{
  // ⚠️ Главное утверждение прогона, и формулировка у него несимметричная.
  //
  // Сначала я написал «обе копии обязаны давать один ответ» — и прогон тут же
  // нашёл расхождение на `2027-01-07T00:00:00.000Z` (а такая дата есть в боевой
  // базе, это VIP). В полночь UTC правило тарифа уже считает срок вышедшим, а
  // запрос уборки, огрублённый до суток, перевернёт статус только назавтра.
  //
  // Разобрав, вижу: это не беда, а ОТСТАВАНИЕ В ПОЛЬЗУ ЗАПЛАТИВШЕГО. С витрины
  // объявление прячет правило (`isOnDisplay` смотрит на дату, а не на статус),
  // подъёмы в это время не расходуются — тоже по правилу. Отстаёт только
  // пометка `status: inactive`, и не дольше суток.
  //
  // Опасно РОВНО ОБРАТНОЕ, и это и был пункт 7: уборка бежит впереди правила и
  // отнимает оплаченный день. Поэтому утверждение такое: «уборка не считает
  // истёкшим то, что правило ещё считает живым».
  const cases = ['2026-12-24', '2026-12-28T19:59:59.000Z', '2027-01-07T00:00:00.000Z'];
  const days = [
    '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
    '2026-12-28', '2026-12-29', '2027-01-07', '2027-01-08'
  ];

  let aheadOfRule = 0;
  let laggingBehind = 0;
  for (const stored of cases) {
    for (const day of days) {
      const at = runAt(day);
      const byQuery = expiredByCleanupQuery(stored, at.toISOString().slice(0, 10));
      const byRule = expiredByTierRule(stored, at.getTime());
      if (byQuery && !byRule) {
        aheadOfRule += 1;
        console.log(`     ОТНИМАЕТ ДЕНЬ: ${stored} на ${day} — уборка скрыла, тариф ещё жив`);
      } else if (!byQuery && byRule) {
        laggingBehind += 1;
      }
    }
  }
  check(`${cases.length} × ${days.length} сочетаний, уборка впереди правила`, aheadOfRule, 0);
  console.log(`     (отставаний в пользу заплатившего: ${laggingBehind} — это допустимо)`);
}

console.log('\n=== 5. Битая дата считается истёкшей, а не вечной ===');
check('не разбирается — истёк', expiredByTierRule('не дата', Date.now()), true);

console.log(failed === 0 ? '\nВСЁ СОШЛОСЬ' : `\nНЕ СОШЛОСЬ: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
