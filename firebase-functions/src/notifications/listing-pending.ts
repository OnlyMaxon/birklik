import {notifyModerators} from './moderators';

/**
 * Уведомление модераторам: объявление пришло на проверку.
 *
 * ## Чего не было
 *
 * О новой БРОНИ модератор узнавал (`notifyBookingCreated`), о новой
 * РЕГИСТРАЦИИ узнавал (`notifyUserRegistered`), а о новом ОБЪЯВЛЕНИИ — нет.
 * Триггера на `properties` не существовало вовсе, и вида уведомления под это
 * тоже не было ни в типах, ни на экранах. То есть про очередь модерации
 * модератор узнавал, только если сам её откроет.
 *
 * Нашлось не аудитом, а владельцем, который этим пользуется: «бронь приходит, а
 * объявление на проверку — нет». Добавлено 29.12.2026.
 *
 * ## Когда шлём
 *
 * Поводов РОВНО ДВА, и второй не менее важен первого:
 *
 *  1. объявление создано сразу со `pending` — так подаётся обычный тариф;
 *  2. объявление ПЕРЕВЕДЕНО в `pending` из другого состояния — так попадает в
 *     очередь платное. Оно рождается `draft` (до оплаты его в очереди быть не
 *     должно), и в `pending` его переводит `applyPaidTier` после ответа банка.
 *
 * Шли мы только по первому поводу — платные объявления в очередь приходили бы
 * молча, то есть ровно те, за которые заплачено.
 *
 * ⚠️ Отсюда следует `onWrite` вместо `onCreate` и сверка ПРЕЖНЕГО состояния:
 * уведомление уходит на ПЕРЕХОД в `pending`, а не при каждой правке
 * ожидающего объявления. Иначе модератор, поправивший текст в очереди, слал бы
 * весть сам себе и остальным.
 *
 * ## Куда ведёт нажатие
 *
 * ⚠️ Идентификатор объявления лежит в `listingId`, а НЕ в `propertyId` и не в
 * `relatedId`, и это сделано нарочно. Сборки приложения 1.0.15–1.0.17 на
 * незнакомый вид уведомления открывают `/property/<propertyId ?? relatedId>`, а
 * страница объявления отдаёт «не найдено» всему, что снято с витрины, — и
 * ожидающему проверки тоже. Модератор нажал бы и увидел «не найдено», то есть
 * поломку. С полем, которого старые сборки не знают, нажатие просто ничего не
 * делает — это честнее. Сайт и следующая сборка читают `listingId` и ведут в
 * очередь модерации.
 */

/** Сколько символов заголовка показываем, чтобы строка не разъезжалась. */
const MAX_TITLE = 60;

interface PropertyData {
  status?: unknown;
  title?: unknown;
  ownerId?: unknown;
  listingTier?: unknown;
}

/** Заголовок объявления одной строкой: карта `{az, en, ru}` либо уже строка. */
function titleOf(value: unknown): string {
  const raw =
    typeof value === 'string'
      ? value
      : value && typeof value === 'object'
        ? ((value as Record<string, unknown>).az as string) ||
          ((value as Record<string, unknown>).en as string) ||
          ((value as Record<string, unknown>).ru as string) ||
          ''
        : '';
  const trimmed = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return trimmed.length > MAX_TITLE ? `${trimmed.slice(0, MAX_TITLE)}…` : trimmed;
}

export async function notifyListingPending(
  propertyId: string,
  before: PropertyData | null,
  after: PropertyData | null
): Promise<void> {
  if (!after) return;
  if (after.status !== 'pending') return;
  // Уже было ожидающим — значит это обычная правка, а не приход в очередь.
  if (before?.status === 'pending') return;

  const title = titleOf(after.title);
  const tier = typeof after.listingTier === 'string' ? after.listingTier : 'standard';
  const paid = tier === 'premium' || tier === 'vip';

  const sent = await notifyModerators(
    {
      type: 'listingPending',
      // По-английски, как все серверные тексты: язык читателя в этот миг
      // неизвестен. Приложение и сайт показывают свой заголовок по виду.
      title: 'New listing awaiting review',
      // Тариф назван в тексте намеренно: платное объявление в очереди стоит
      // разобрать раньше — за него уже заплачено, и оно висит неопубликованным.
      message: title
        ? `${title}${paid ? ` · ${tier}` : ''}`
        : `A listing was submitted for review${paid ? ` · ${tier}` : ''}`,
      listingId: propertyId,
      listingTier: tier,
      // ⚠️ Владелец в `relatedUserId`, а не в `relatedId`: второе на экранах
      // означает объявление, и нажатие уехало бы на страницу пользователя как
      // на объявление.
      relatedUserId: typeof after.ownerId === 'string' ? after.ownerId : '',
    },
    // Своё же объявление модератор в очередь отправить может — себе об этом не
    // сообщаем, остальным сообщаем.
    {except: [typeof after.ownerId === 'string' ? after.ownerId : undefined]}
  );

  if (sent === 0) {
    console.warn('[Moderation] Модераторов не нашлось, об объявлении никто не узнал:', propertyId);
  }
}
