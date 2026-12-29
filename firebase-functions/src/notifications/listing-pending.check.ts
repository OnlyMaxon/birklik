#!/usr/bin/env ts-node
// firebase-functions/src/notifications/listing-pending.check.ts
/**
 * Когда об объявлении надо сказать модераторам, а когда нет.
 *
 * ⚠️ Проверяется РЕШЕНИЕ, а не рассылка. Рассылка требует базы, а решение —
 * чистое: его принимают по прежнему и новому состоянию документа. Именно в
 * решении и прячется вся беда: на `onCreate` молчаливо терялись бы платные
 * объявления (они рождаются `draft`), а без сверки прежнего состояния каждая
 * правка ожидающего объявления слала бы весть заново.
 *
 * Запуск: `pnpm listing:check`
 */

// ⚠️ `export {}` делает файл МОДУЛЕМ, а не скриптом. Без него всё, что здесь
// объявлено, попадает в общее пространство имён проекта и сталкивается с тем же
// `check` из соседнего прогона (`expiry.check.ts`) — проверка типов падает с
// «Duplicate function implementation». Прогоны ничего друг у друга не ввозят, и
// модулями сами по себе не становятся.
export {};

type Status = 'draft' | 'pending' | 'active' | 'rejected' | 'inactive' | undefined;

/**
 * Та же развилка, что в `notifyListingPending`.
 *
 * ⚠️ Это КОПИЯ условия, и копия намеренная: настоящая функция тянет за собой
 * `firebase-admin`, а он без ключа боевой базы не заводится. Копия короткая и
 * стоит рядом с проверяемым файлом; разойдутся — разойдутся заметно, потому что
 * условие тут в три строки. Так же устроены соседние прогоны.
 */
function shouldNotify(before: Status, after: Status): boolean {
  if (after !== 'pending') return false;
  if (before === 'pending') return false;
  return true;
}

let failures = 0;

function check(name: string, actual: boolean, expected: boolean): void {
  if (actual === expected) {
    console.log(` ✔ ${name}`);
  } else {
    console.log(` ✘ ${name} — ждали ${expected}, получили ${actual}`);
    failures += 1;
  }
}

console.log('=== 1. Обычный тариф: рождается сразу на проверке ===');
check('создано как pending — шлём', shouldNotify(undefined, 'pending'), true);

console.log('\n=== 2. Платный тариф: draft до оплаты, pending после ===');
check('создано как draft — молчим', shouldNotify(undefined, 'draft'), false);
check('draft → pending после оплаты — ШЛЁМ', shouldNotify('draft', 'pending'), true);

console.log('\n=== 3. Правка уже ожидающего не шлёт заново ===');
check('pending → pending — молчим', shouldNotify('pending', 'pending'), false);

console.log('\n=== 4. Разбор модератором ===');
check('pending → active — молчим', shouldNotify('pending', 'active'), false);
check('pending → rejected — молчим', shouldNotify('pending', 'rejected'), false);

console.log('\n=== 5. Возврат в очередь ===');
// Модератор вернул объявление на доработку, владелец исправил и подал снова.
check('active → pending — шлём', shouldNotify('active', 'pending'), true);
check('rejected → pending — шлём', shouldNotify('rejected', 'pending'), true);
check('inactive → pending — шлём', shouldNotify('inactive', 'pending'), true);

console.log('\n=== 6. Удаление ===');
// `onWrite` зовётся и на удалении: нового состояния нет вовсе.
check('документ удалён — молчим', shouldNotify('pending', undefined), false);

if (failures > 0) {
  console.log(`\nНЕ СОШЛОСЬ: ${failures}`);
  process.exit(1);
}
console.log('\nВСЁ СОШЛОСЬ');
