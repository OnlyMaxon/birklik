// functions/src/cleanup/firestore-cleanup.ts
import {admin} from '../firebase-admin';
import { validateSafeDelete, CLEANUP_RULES } from '../utils/cleanup-safety';
import { ownedImagePath } from '../utils/storage-paths';

interface CleanupLog {
  timestamp: Date;
  type: string;
  status: 'success' | 'failed' | 'partial';
  count: number;
  deletedIds: string[];
  error?: string;
  duration: number;
}

/**
 * Сколько часов платёж в статусе awaiting_payment считается живым.
 * MPI-сессия банка живёт 1 час, сутки — запас на задержанный колбэк.
 * Дальше платёж мёртв: колбэк уже не придёт, и держать драфт незачем.
 */
export const PAYMENT_GRACE_HOURS = 24;

/** Возраст документа в часах по полю createdAt (Timestamp либо ISO-строка). */
function ageInHours(createdAt: any): number {
  if (!createdAt) return Infinity; // без даты считаем протухшим
  const date = createdAt?.toDate?.() ?? new Date(createdAt);
  const ms = date.getTime();
  if (Number.isNaN(ms)) return Infinity;
  return (Date.now() - ms) / 3600000;
}

/**
 * Скрывает объявления с истёкшим premium/VIP: status → inactive, expiredAt = now.
 *
 * listingTier и premiumExpiresAt/vipExpiresAt НЕ трогаем — они нужны кнопке
 * «Продлить» и подписи «тариф истёк» в кабинете.
 *
 * ⚠️ Ничего не удаляется и удаляться не должно. Объявление вместе с фотографиями
 * остаётся в базе сколько угодно долго — оно просто уходит с витрины: главная,
 * страницы регионов, поиск, карта сайта и блок похожих отбирают только `active`.
 * Владелец продлевает тариф и возвращает объявление, ничего не заполняя заново.
 * Прежняя `cleanupInactiveListings` сносила такие записи через 30 дней вместе с
 * фотографиями — удалена намеренно, восстанавливать не надо.
 */
export async function cleanupExpiredPremium(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  let count = 0;

  try {
    // ⚠️⚠️ **Сравниваем с ДАТОЙ БЕЗ ВРЕМЕНИ, и это не придирка.**
    //
    // Дата окончания пишется коротким видом: `apply-tier.ts` возвращает
    // `'2026-12-24'`. Сравнение строк: короткая строка — это начало длинной, а
    // значит сортируется раньше. Выходило
    // `'2026-12-24' < '2026-12-24T03:00:00.000Z'` — истина, и объявление
    // снималось с витрины в 03:00 UTC своего ПОСЛЕДНЕГО ОПЛАЧЕННОГО дня, то
    // есть в 07:00 по Баку. Человек терял день из каждого оплаченного срока —
    // для покупки на 14 дней это 7% оплаченного.
    //
    // Ровно та ловушка, против которой в ядре написан отдельный разборщик
    // (`core/src/utils/premium-helper.ts`: «date-only даёт полночь UTC — значит
    // последний оплаченный день считался бы прошедшим с самого утра»). Больше
    // того, внутри самих функций две копии правила не сходились: `isTierExpired`
    // в `boost/daily-boosts.ts` дотягивает короткую дату до конца дня и считает
    // последний день действующим, а этот запрос его уже вычёркивал.
    //
    // Проверено для ОБОИХ видов хранения, какие есть в базе:
    //
    //   лежит '2026-12-24'                  24-го: '…24' < '…24' → ложь, действует ✓
    //                                       25-го: '…24' < '…25' → истина, истёк ✓
    //   лежит '2026-12-24T23:59:59.999Z'    24-го: длиннее с хвостом → ложь ✓
    //    (его пишет редактор модератора)    25-го: '…24T23…' < '…25' → истина ✓
    //
    // Индекс не меняется — сравнение то же, меняется только значение.
    // Аудит 2026-12-24, пункт 7.
    const today = new Date().toISOString().slice(0, 10);
    // Для отметки о скрытии нужен полный момент: `expiredAt` читают как время, а
    // не как границу сравнения.
    const now = new Date().toISOString();
    const batch = admin.firestore().batch();

    const premiumQuery = await admin
      .firestore()
      .collection('properties')
      .where('listingTier', '==', 'premium')
      .where('premiumExpiresAt', '<', today)
      .where('status', '==', 'active')
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    for (const doc of premiumQuery.docs) {
      batch.update(doc.ref, {
        status: 'inactive',
        expiredAt: now,
      });
      deletedIds.push(doc.id);
      count++;
    }

    const vipQuery = await admin
      .firestore()
      .collection('properties')
      .where('listingTier', '==', 'vip')
      .where('vipExpiresAt', '<', today)
      .where('status', '==', 'active')
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    for (const doc of vipQuery.docs) {
      batch.update(doc.ref, {
        status: 'inactive',
        expiredAt: now,
      });
      deletedIds.push(doc.id);
      count++;
    }

    if (count > 0) {
      await batch.commit();
    }

    return { timestamp: new Date(), type: 'expired_premium', status: 'success', count, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupExpiredPremium:', error);
    return { timestamp: new Date(), type: 'expired_premium', status: 'failed', count, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Удаляет pending-объявления старше 30 дней (зависшие без модерации).
 * Коллекция: properties. Статус 'pending' — ожидает модерацию.
 */
export async function cleanupStalePendingListings(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  let count = 0;

  try {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const query = await admin
      .firestore()
      .collection('properties')
      .where('status', '==', 'pending')
      .where('createdAt', '<', thirtyDaysAgo)
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    // ⚠️ Снимки собираются ДО `batch.commit()`, и только у тех объявлений, что
    // действительно удаляются (пропущенные проверкой — не трогать). Прежде
    // здесь передавался id, а функция читала документ уже после удаления:
    // выходила по `!doc.exists`, и фотографии зависших объявлений оставались
    // в хранилище навсегда, открытые на чтение по прямой ссылке.
    const images: PropertyImage[] = [];
    const batch = admin.firestore().batch();

    for (const doc of query.docs) {
      const validation = await validateSafeDelete(doc.data());
      if (!validation.safe) {
        console.warn(`[SKIP] ${doc.id}: ${validation.reason}`);
        continue;
      }
      // Пары «адрес + владелец»: по одному адресу не узнать, чей это файл, а
      // удалять можно только из папки владельца объявления.
      images.push(...propertyImages(doc.data()));
      batch.delete(doc.ref);
      deletedIds.push(doc.id);
      count++;
    }

    if (count > 0) {
      await batch.commit();
      await deletePropertyImages(images);
    }

    return { timestamp: new Date(), type: 'stale_pending_listings', status: 'success', count, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupStalePendingListings:', error);
    return { timestamp: new Date(), type: 'stale_pending_listings', status: 'failed', count, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Удаляет отклонённые бронирования старше 30 дней.
 * Коллекция: bookings. Статус 'rejected' существует в схеме.
 */
export async function cleanupRejectedBookings(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  let count = 0;

  try {
    // ⚠️⚠️ **`.toISOString()` обязателен, и без него выборка ВСЕГДА ПУСТА.**
    //
    // Брони хранят `createdAt` СТРОКОЙ (`actions.ts`: `new Date().toISOString()`).
    // А `new Date(...)` уезжает в Firestore меткой времени, и в порядке
    // сортировки Firestore `Timestamp` идёт РАНЬШЕ любой строки. Значит условие
    // «строка меньше метки времени» ложно для каждого документа подряд.
    //
    // Отказа при этом нет: в журнале каждую неделю бодрое `count: 0`, и
    // отличить это от «нечего удалять» нельзя ничем. Соседние уборки написаны
    // верно, выпало ровно в двух местах — и оба про брони. То есть отклонённые
    // и отменённые брони не удалялись НИКОГДА, а внутри каждой лежат имя, почта
    // и телефон гостя: срок хранения существовал на бумаге и не исполнялся.
    // Аудит 2026-12-24, пункт 8.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const query = await admin
      .firestore()
      .collection('bookings')
      .where('status', '==', 'rejected')
      .where('createdAt', '<', thirtyDaysAgo)
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    const batch = admin.firestore().batch();
    for (const doc of query.docs) {
      batch.delete(doc.ref);
      deletedIds.push(doc.id);
      count++;
    }
    if (count > 0) await batch.commit();

    return { timestamp: new Date(), type: 'rejected_bookings', status: 'success', count, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupRejectedBookings:', error);
    return { timestamp: new Date(), type: 'rejected_bookings', status: 'failed', count, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Удаляет отменённые бронирования старше 90 дней.
 */
export async function cleanupCancelledBookings(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  let count = 0;

  try {
    // ⚠️⚠️ **`.toISOString()` обязателен, и без него выборка ВСЕГДА ПУСТА.**
    //
    // Брони хранят `createdAt` СТРОКОЙ (`actions.ts`: `new Date().toISOString()`).
    // А `new Date(...)` уезжает в Firestore меткой времени, и в порядке
    // сортировки Firestore `Timestamp` идёт РАНЬШЕ любой строки. Значит условие
    // «строка меньше метки времени» ложно для каждого документа подряд.
    //
    // Отказа при этом нет: в журнале каждую неделю бодрое `count: 0`, и
    // отличить это от «нечего удалять» нельзя ничем. Соседние уборки написаны
    // верно, выпало ровно в двух местах — и оба про брони. То есть отклонённые
    // и отменённые брони не удалялись НИКОГДА, а внутри каждой лежат имя, почта
    // и телефон гостя: срок хранения существовал на бумаге и не исполнялся.
    // Аудит 2026-12-24, пункт 8.
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();

    const query = await admin
      .firestore()
      .collection('bookings')
      .where('status', '==', 'cancelled')
      .where('createdAt', '<', ninetyDaysAgo)
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    const batch = admin.firestore().batch();
    for (const doc of query.docs) {
      batch.delete(doc.ref);
      deletedIds.push(doc.id);
      count++;
    }
    if (count > 0) await batch.commit();

    return { timestamp: new Date(), type: 'cancelled_bookings', status: 'success', count, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupCancelledBookings:', error);
    return { timestamp: new Date(), type: 'cancelled_bookings', status: 'failed', count, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Удаляет тестовые объявления (isTest: true) старше 7 дней.
 */
export async function cleanupTestData(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  let count = 0;

  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const query = await admin
      .firestore()
      .collection('properties')
      .where('isTest', '==', true)
      .where('createdAt', '<', sevenDaysAgo)
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    // ⚠️ Снимки собираются ДО удаления документов. Прежде `deletePropertyImages`
    // принимала id и читала документ уже ПОСЛЕ `batch.commit()` — попадала на
    // `!doc.exists` и молча выходила, так что файлы тестовых объявлений не
    // удалялись никогда, а журнал при этом показывал успех.
    const images: PropertyImage[] = [];
    const batch = admin.firestore().batch();
    for (const doc of query.docs) {
      images.push(...propertyImages(doc.data()));
      batch.delete(doc.ref);
      deletedIds.push(doc.id);
      count++;
    }
    if (count > 0) {
      await batch.commit();
      await deletePropertyImages(images);
    }

    return { timestamp: new Date(), type: 'test_data', status: 'success', count, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupTestData:', error);
    return { timestamp: new Date(), type: 'test_data', status: 'failed', count, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Снимок объявления вместе с тем, кому он принадлежит.
 *
 * ⚠️ Пара, а не просто адрес: удалять файл можно только из папки владельца
 * объявления, а по одному адресу этого не узнать — его пишет сам человек.
 */
interface PropertyImage {
  url: string;
  ownerId: string;
}

/** Снимки объявления парами «адрес + владелец». */
function propertyImages(data: FirebaseFirestore.DocumentData | undefined): PropertyImage[] {
  const ownerId = String(data?.ownerId ?? '');
  return ((data?.images as unknown[]) || []).map((image) => ({url: String(image), ownerId}));
}

/**
 * Убирает файлы снимков.
 *
 * ⚠️ Принимает АДРЕСА, а не id объявления: к моменту вызова документов уже нет,
 * и прочитать поле `images` негде.
 */
async function deletePropertyImages(images: PropertyImage[]): Promise<void> {
  const bucket = admin.storage().bucket();
  const failed: string[] = [];

  for (const {url, ownerId} of images) {
    // ⚠️ Хозяин сверяется обязательно: список снимков пишет сам человек, а
    // удаляем мы под сервис-аккаунтом. Разбор — в шапке `ownedImagePath`.
    const decision = ownedImagePath(url, ownerId);
    if (decision.kind === 'unparsed') {
      // Неразобранный адрес — это не «нечего удалять», а незамеченная потеря.
      failed.push(`${url} — адрес не разобрался`);
      continue;
    }
    if (decision.kind === 'foreign') {
      // Не беда и не отказ: в базе есть объявления, чьи снимки лежат в папке
      // другого человека. Такой файл подберёт недельная уборка ничьих снимков.
      failed.push(
        `${decision.path} — чужая папка ${decision.folder || '—'} при владельце ${ownerId || '—'}, пропущено`
      );
      continue;
    }
    try {
      await bucket.file(decision.path).delete();
    } catch (error: any) {
      if (error?.code !== 404) failed.push(`${decision.path} — ${error?.message || error}`);
    }
  }

  if (failed.length > 0) {
    console.warn(`[WARN] deletePropertyImages: не убрано ${failed.length} из ${images.length} снимков:`, failed);
  }
}

// cleanupInactiveListings удалена намеренно (2026-08-31).
//
// Она сносила объявления со статусом 'inactive' через 30 дней после истечения
// тарифа — вместе с фотографиями. По решению владельца площадки истёкшее
// объявление не удаляется никогда: оно остаётся в базе целиком и лишь пропадает
// с витрины, чтобы владелец мог вернуть его одним продлением, ничего не заполняя
// заново. Скрытие делает cleanupExpiredPremium, см. выше.

/**
 * Удаляет донесения об ошибках, чей срок хранения вышел.
 *
 * Заменяет политику TTL самой Firestore. Поле `expiresAt` (90 дней) функция
 * `reportClientError` пишет в каждую запись с самого начала — но **дата в
 * документе сама ничего не удаляет**. Чтобы по ней удалялось, в настройках базы
 * нужна политика TTL, и включается она только руками в консоли: кодом её не
 * выразить, в `firestore.indexes.json` её нет, выкладкой она не ставится.
 * Проверено 2026-11-23: в проекте не включено ни одной. Владелец предпочёл
 * сделать это кодом — так оно выкладывается командой и не забывается.
 *
 * ⚠️ Запись БЕЗ `expiresAt` не удаляется никогда. Неравенство в Firestore
 * пропускает документы, у которых поля нет вовсе, — то есть случайно занесённое
 * руками или оставшееся от старой версии останется лежать. Это и нужно: сносить
 * то, чей срок неизвестен, здесь не за что.
 *
 * ⚠️ Предел `maxDeletesPerRun` (100) здесь НЕ годится, и это не вольность.
 * Донесений в сутки единицы, но ровно в тот день, когда сломается сборка, их
 * станут тысячи — и уборка со сотней за неделю не догонит никогда. Поэтому
 * сносим пачками по 450 (предел пакета Firestore — 500) и не больше десяти
 * пачек за запуск: потолок есть, но он на два порядка выше обычного дня.
 */
export async function cleanupExpiredClientErrors(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];
  const BATCH = 450;
  const MAX_BATCHES = 10;

  try {
    for (let pass = 0; pass < MAX_BATCHES; pass++) {
      const snap = await admin
        .firestore()
        .collection('clientErrors')
        .where('expiresAt', '<', admin.firestore.Timestamp.now())
        .limit(BATCH)
        .get();

      if (snap.empty) break;

      const batch = admin.firestore().batch();
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
        deletedIds.push(doc.id);
      }
      await batch.commit();

      if (snap.size < BATCH) break;
    }

    console.log(`[Cleanup] донесений с истёкшим сроком удалено: ${deletedIds.length}`);
    return {
      timestamp: new Date(),
      type: 'expired_client_errors',
      status: 'success',
      count: deletedIds.length,
      deletedIds,
      duration: Date.now() - startTime,
    };
  } catch (error: any) {
    console.error('[ERROR] cleanupExpiredClientErrors:', error);
    return {
      timestamp: new Date(),
      type: 'expired_client_errors',
      status: 'failed',
      count: 0,
      deletedIds,
      error: error.message,
      duration: Date.now() - startTime,
    };
  }
}

/**
 * Удаляет запросы на отмену, чья бронь больше не существует.
 *
 * Такой запрос никому не виден и ничего не значит: интерфейс владельца работает
 * от статуса самой брони, а её уже нет. В боевой базе их накопилось 52 штуки —
 * все со времён, когда поток отмены создавал документ и слал уведомление, а
 * обработать его было нечем.
 *
 * Источник новых сирот перекрыт в приложении: `deleteBooking` теперь удаляет
 * запрос вместе с бронью. Эта функция — сеть под ним, на случай удалений мимо
 * приложения (чистка объявлений, ручные правки в консоли).
 */
/**
 * ⚠️ Коллекция УПРАЗДНЕНА — пункт 23 аудита 2026-12-24. Писать в неё перестали
 * обе площадки: состояние отмены и раньше жило в самой брони, а читателей у
 * `cancellationRequests` не было ни на одной.
 *
 * Уборка ОСТАВЛЕНА нарочно, и это не забытый код. Она единственное, что может
 * вымести остатки: правила по-прежнему позволяют старым сборкам приложения
 * удалять здесь за собой, но сами они по коллекции не ходят, а в браузере мог
 * остаться открытым давний вкладыш кабинета, который успеет записать документ
 * до выкладки. Замер 24.12.2026: 0 документов.
 *
 * Убирать эту функцию — когда коллекция простоит пустой достаточно долго, и
 * тогда же закрывать чтение в правилах.
 */
export async function cleanupOrphanedCancellationRequests(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];

  try {
    const snap = await admin
      .firestore()
      .collection('cancellationRequests')
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    // Существование брони проверяется по одному документу на запрос. Их немного,
    // и точечное чтение надёжнее выборки: бронь могла быть удалена только что.
    for (const doc of snap.docs) {
      const bookingId = doc.data().bookingId;
      if (!bookingId) {
        deletedIds.push(doc.id);
        continue;
      }
      const booking = await admin.firestore().collection('bookings').doc(bookingId).get();
      if (!booking.exists) deletedIds.push(doc.id);
    }

    if (deletedIds.length > 0) {
      const batch = admin.firestore().batch();
      for (const id of deletedIds) {
        batch.delete(admin.firestore().collection('cancellationRequests').doc(id));
      }
      await batch.commit();
    }

    console.log(`[Cleanup] запросов на отмену без брони удалено: ${deletedIds.length}`);
    return { timestamp: new Date(), type: 'orphaned_cancellation_requests', status: 'success', count: deletedIds.length, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] cleanupOrphanedCancellationRequests:', error);
    return { timestamp: new Date(), type: 'orphaned_cancellation_requests', status: 'failed', count: 0, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

/**
 * Переводит зависшие awaiting_payment в 'expired'.
 *
 * Из awaiting_payment платёж выходит только по колбэку банка. Если колбэк не
 * пришёл (пользователь закрыл вкладку, банк не ответил), запись висит вечно —
 * а вместе с ней бессмертен и драфт, который на неё завязан.
 *
 * Фильтр по возрасту сделан в коде, а не третьим where: иначе Firestore
 * потребует новый составной индекс.
 */
export async function expireStalePayments(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];

  try {
    const snap = await admin
      .firestore()
      .collection('payments')
      .where('status', '==', 'awaiting_payment')
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    const stale = snap.docs.filter((d) => ageInHours(d.data().createdAt) > PAYMENT_GRACE_HOURS);

    if (stale.length > 0) {
      const batch = admin.firestore().batch();
      for (const doc of stale) {
        batch.update(doc.ref, {
          status: 'expired',
          expiredAt: new Date().toISOString(),
        });
        deletedIds.push(doc.id);
      }
      await batch.commit();
    }

    console.log(`[Cleanup] stale payments expired: ${deletedIds.length}`);
    return { timestamp: new Date(), type: 'stale_payments', status: 'success', count: deletedIds.length, deletedIds, duration: Date.now() - startTime };
  } catch (error: any) {
    console.error('[ERROR] expireStalePayments:', error);
    return { timestamp: new Date(), type: 'stale_payments', status: 'failed', count: deletedIds.length, deletedIds, error: error.message, duration: Date.now() - startTime };
  }
}

// Удаляет draft-объявления старше 2 часов — брошенные без инициации оплаты.
// Drafts с активным awaiting_payment пропускаются: callback может ещё не дойти.
// MPI-сессия банка = 1 час; cleanup = 2 часа — достаточный запас,
// но callback задержан или не отправлен банком → пропертя должна выжить.
//
// Защита действует не бесконечно, а PAYMENT_GRACE_HOURS: платёж выходит из
// awaiting_payment только по колбэку банка, и если тот не пришёл, драфт вместе
// с фотографиями оставался бы в базе навсегда. Проверка возраста продублирована
// здесь намеренно — expireStalePayments может не успеть отработать.
export async function cleanupOrphanedDrafts(): Promise<CleanupLog> {
  const startTime = Date.now();
  const deletedIds: string[] = [];

  try {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const snap = await admin.firestore()
      .collection('properties')
      .where('status', '==', 'draft')
      .where('createdAt', '<', twoHoursAgo)
      .limit(CLEANUP_RULES.maxDeletesPerRun)
      .get();

    // Пары «адрес + владелец»: удалять можно только из папки владельца, а по
    // одному адресу этого не узнать — его пишет сам человек.
    const imagesByProp = new Map<string, PropertyImage[]>();

    for (const doc of snap.docs) {
      // Проверяем наличие активного платежа ДО любого удаления
      const activePayment = await admin.firestore()
        .collection('payments')
        .where('propertyId', '==', doc.id)
        .where('status', '==', 'awaiting_payment')
        .get();

      const pending = activePayment.docs.filter(
        (p) => ageInHours(p.data().createdAt) <= PAYMENT_GRACE_HOURS
      );

      if (pending.length > 0) {
        console.warn(`[Cleanup] Skip draft ${doc.id}: has active awaiting_payment (MPI callback may be pending)`);
        continue;
      }

      // Платежи есть, но все протухли — помечаем, чтобы не висели вечно
      for (const p of activePayment.docs) {
        await p.ref.update({ status: 'expired', expiredAt: new Date().toISOString() });
        console.warn(`[Cleanup] Payment ${p.id} expired: no callback within ${PAYMENT_GRACE_HOURS}h`);
      }

      imagesByProp.set(doc.id, propertyImages(doc.data()));
      deletedIds.push(doc.id);
    }

    if (deletedIds.length > 0) {
      const batch = admin.firestore().batch();
      deletedIds.forEach(id => {
        batch.delete(admin.firestore().collection('properties').doc(id));
      });
      await batch.commit();

      // ⚠️ Прежде здесь стояло `url.match(/\/o\/(.+?)\?/)` — ни проверки
      // префикса, ни проверки хозяина. Эта уборка ходит КАЖДЫЕ ДВА ЧАСА по
      // любым черновикам, а список снимков пишет сам человек: достаточно было
      // создать черновик с чужими адресами и подождать, чтобы навсегда стереть
      // чужие фотографии. Аудит 2026-12-24, пункт 2.
      const bucket = admin.storage().bucket();
      for (const [propertyId, images] of imagesByProp) {
        for (const {url, ownerId} of images) {
          const decision = ownedImagePath(url, ownerId);
          if (decision.kind === 'unparsed') {
            console.warn(`[Cleanup] Черновик ${propertyId}: адрес снимка не разобрался, файл остался:`, url);
            continue;
          }
          if (decision.kind === 'foreign') {
            console.warn(
              `[Cleanup] Черновик ${propertyId}: снимок в ЧУЖОЙ папке — не трогаю: ` +
              `${decision.path} (папка ${decision.folder || '—'}, владелец ${ownerId || '—'})`
            );
            continue;
          }
          try {
            await bucket.file(decision.path).delete();
          } catch { /* файл уже удалён */ }
        }
      }
    }

    console.log(`[Cleanup] Orphaned drafts deleted: ${deletedIds.length}`);
    return { timestamp: new Date(), type: 'orphaned_drafts', status: 'success', count: deletedIds.length, deletedIds, duration: Date.now() - startTime };
  } catch (error) {
    console.error('[Cleanup] orphaned_drafts failed:', error);
    return { timestamp: new Date(), type: 'orphaned_drafts', status: 'failed', count: 0, deletedIds, error: (error as any).message, duration: Date.now() - startTime };
  }
}

/**
 * Отчёты о прогонах живут в Cloud Logging, а не в Firestore: коллекция
 * cleanup-logs росла на 24 документа в сутки, почти все — пустые прогоны.
 */
export async function runAllCleanups(): Promise<CleanupLog[]> {
  // «Ручная», а не «еженедельная»: по расписанию этот набор не ходит вообще,
  // добраться до него можно только через `pnpm cleanup:execute`.
  console.log('[INFO] Ручная чистка Firestore: старт...');

  // cleanupExpiredPremium здесь нет намеренно: она ходит по своему расписанию
  // (функция expirePaidTiers, ежедневно) и ничего не удаляет — ей не место в
  // ручной чистке. Удаление истёкших объявлений не делается вовсе.
  const settled = await Promise.allSettled([
    cleanupStalePendingListings(),
    cleanupRejectedBookings(),
    cleanupCancelledBookings(),
    cleanupTestData(),
  ]);

  const results: CleanupLog[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      results.push(result.value);
      console.log(`[Cleanup] ${result.value.type}: ${result.value.status}, удалено ${result.value.count}`, result.value.deletedIds);
    } else {
      console.error('[ERROR] Cleanup task failed:', result.reason);
    }
  }

  console.log('[INFO] Firestore cleanup done:', results.map(r => `${r.type}:${r.count}`).join(', '));
  return results;
}
