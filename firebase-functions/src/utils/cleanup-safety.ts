// functions/src/utils/cleanup-safety.ts
/**
 * Предел на размер прогона уборки и проверка перед удалением объявления.
 *
 * ## ⚠️⚠️ Чего этот файл НЕ ДЕЛАЕТ — прочитать до того, как на него положиться
 *
 * Он НЕ является общим слоем защиты всей уборки, хотя выглядел им. Так и
 * назывался — «Правила безопасности для очистки данных. Защищает от случайного
 * удаления важных данных», — и половина содержимого была украшением: списка
 * защищённых коллекций и обязательных полей не читал НИКТО, а из четырёх
 * защищённых статусов три (`premium`, `featured`, `published`) в этой системе
 * не существуют вовсе. Пункт 36 аудита 2026-12-24.
 *
 * Опасности в этом не было. Опасность была в том, что при следующей правке
 * кто-нибудь решил бы, что уборка прикрыта, — и не стал бы проверять руками.
 * Поэтому украшение убрано: ниже осталось ровно то, что работает.
 *
 * `validateSafeDelete` зовётся ИЗ ОДНОГО МЕСТА — уборки зависших объявлений в
 * `cleanup/firestore-cleanup.ts`. Мимо неё идут: отклонённые и отменённые
 * брони, тестовые данные, брошенные черновики со снимками. У каждой из этих
 * уборок своя проверка на месте, и это осознанно — условия у них разные, —
 * но ОБЩЕГО предохранителя у уборки нет. Не считайте, что есть.
 *
 * `maxDeletesPerRun` читают все десять уборок, и вот он настоящий: без него
 * один прогон мог бы вынести коллекцию целиком.
 */

export const CLEANUP_RULES = {
  /**
   * Статусы, которые уборка не трогает ни при каких условиях.
   *
   * ⚠️ Список ровно из одного значения, и это правильно. Было четыре, но
   * `premium`, `featured` и `published` в площадке не встречаются: платный
   * тариф лежит в `listingTier`, а статусы бывают только `active`, `inactive`,
   * `pending`, `draft` и `rejected`. Три лишних имени создавали впечатление
   * проверки, которой не было.
   */
  protectedStatuses: ['active'],

  /** Сколько дней документ обязан прожить, прежде чем уборка им займётся. */
  minAgeInDays: {
    draft: 30,
    pending: 30,
    cancelled: 90,
    rejected: 90,
    testData: 7,
    failedBooking: 14,
  },

  /**
   * Потолок на один прогон.
   *
   * ⚠️ Читают ВСЕ уборки, и он единственное, что мешает одному прогону вынести
   * коллекцию целиком. Уменьшать можно, увеличивать — только разобравшись,
   * сколько времени занимает удаление снимков: уборка ходит в хранилище.
   */
  maxDeletesPerRun: 100,
};

/**
 * Можно ли удалять ЭТО объявление.
 *
 * ⚠️ Только объявление и только из уборки зависших — см. шапку файла. Это не
 * общая проверка для всех удалений, и зовущий у неё один.
 */
export async function validateSafeDelete(
  doc: any
): Promise<{ safe: boolean; reason?: string }> {
  // Проверка 1: Защищённые статусы
  if (CLEANUP_RULES.protectedStatuses.includes(doc.status)) {
    return {
      safe: false,
      reason: `Protected status: ${doc.status}`,
    };
  }

  // Проверка 2: Возраст документа
  const ageInDays = calculateAgeInDays(doc.createdAt);
  const requiredAge = CLEANUP_RULES.minAgeInDays[doc.status as keyof typeof CLEANUP_RULES.minAgeInDays];

  if (requiredAge && ageInDays < requiredAge) {
    return {
      safe: false,
      reason: `Too young: ${ageInDays} days (minimum ${requiredAge})`,
    };
  }

  // Проверка 3 убрана.
  //
  // Здесь стояло `if (doc.isActive === true) → небезопасно`, а createProperty
  // ставит `isActive: true` вообще всем объявлениям. То есть проверка блокировала
  // не «живое», а вообще всё, и cleanupStalePendingListings не удалила бы ни
  // одной записи, даже если бы её запустили.
  //
  // Видимость на витрине определяет `status`, и он уже проверен выше списком
  // protectedStatuses. Поле isActive означает другое — временное «занято» на
  // выбранные владельцем даты, к удалению оно отношения не имеет.

  // Проверка 4: Недавние обновления
  if (doc.lastUpdated) {
    const updateAgeInDays = calculateAgeInDays(doc.lastUpdated);
    if (updateAgeInDays < 7) {
      return {
        safe: false,
        reason: `Recently updated: ${updateAgeInDays} days ago`,
      };
    }
  }

  return { safe: true };
}

/**
 * Вычисляет возраст документа в днях
 */
function calculateAgeInDays(timestamp: any): number {
  if (!timestamp) return 0;

  const createdDate =
    timestamp instanceof Date ? timestamp : timestamp.toDate?.() || new Date(timestamp);
  const now = new Date();
  const diffTime = Math.abs(now.getTime() - createdDate.getTime());
  return Math.floor(diffTime / (1000 * 60 * 60 * 24));
}

;

