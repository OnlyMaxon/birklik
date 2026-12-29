import 'server-only'
import {revalidateTag} from 'next/cache'
import {generateDocumentId, runTransaction} from '@/lib/firebase/firestore-rest'
import type {Booking} from '@birklik/core/types'
import {bookingSchema} from '../validators'
import {getProperty, getUserProfile} from '../queries'

/**
 * Создание брони — ОДНА реализация на сайт и приложение.
 *
 * ## Зачем вынесено
 *
 * Бронь создавалась двумя разными способами, и это была причина сразу четырёх
 * находок аудита 2026-12-24:
 *
 * - **сайт** — серверным экшеном, внутри транзакции, с пересчётом цены;
 * - **приложение** — прямой записью в Firestore с телефона
 *   (`addDoc(collection(db, 'bookings'), …)`).
 *
 * В приложении из этого следовало всё остальное. `nights` и `totalPrice`
 * считались НА УСТРОЙСТВЕ и приезжали такими, какими их прислали: правила
 * Firestore сверяют только НАЛИЧИЕ ключей, а арифметики с датами и чтения цены
 * объявления они не умеют (пункт 10). Проверка занятости шла запросом перед
 * записью, а не внутри транзакции — между ними щель, и это записано в самом
 * приложении. Чтобы показать занятые даты, приложению приходилось читать чужие
 * брони целиком, поэтому `bookings` открыты на чтение любому вошедшему вместе с
 * именем, почтой и телефоном каждого гостя (пункт 12).
 *
 * Теперь решает сервер, а откуда пришла личность — забота вызывающего: экшен
 * читает сессионную куку, обработчик `/api/property/book` проверяет токен
 * входа. Ровно так же устроены отзывы и оценки (`interactions.ts`).
 *
 * ## Чего здесь НЕ делается
 *
 * Уведомление владельцу не шлётся: его рассылает триггер `onBookingCreated` по
 * самому документу брони — иначе бронь из приложения до владельца не доходила
 * бы, а с сайта приходила бы дважды.
 */

/** Дольше этого бронь не примем. */
const MAX_NIGHTS = 90

/**
 * Сколько ОЖИДАЮЩИХ заявок человек может держать на одном объявлении.
 *
 * ⚠️ Не вежливость, а защита календаря. Ожидающая заявка ЗАНИМАЕТ ДАТЫ — это
 * видно и в календаре страницы, и в проверке пересечений ниже. Без предела один
 * человек ставил сколько угодно заявок подряд и закрывал объявление целиком.
 */
const MAX_PENDING_PER_PROPERTY = 3

/**
 * Сегодняшняя дата по Баку.
 *
 * ⚠️ Именно по Баку, а не по UTC: площадка живёт здесь, и «сегодня» у человека
 * начинается на четыре часа раньше, чем в UTC. Считай мы по UTC, с полуночи до
 * четырёх утра бронь на сегодня отвергалась бы как «в прошлом». Та же поправка,
 * что у границы месяца в счётчике выручки (`core/src/utils/months.ts`).
 */
const BAKU_OFFSET_MS = 4 * 60 * 60 * 1000
function bakuToday(): string {
  return new Date(Date.now() + BAKU_OFFSET_MS).toISOString().slice(0, 10)
}

export interface BookingActor {
  uid: string
  email?: string | null
}

export type BookingResult =
  | {success: true; booking: Booking}
  | {success: false; error: string}

export async function createBooking(
  actor: BookingActor,
  propertyId: string,
  checkInDate: string,
  checkOutDate: string
): Promise<BookingResult> {
  const parsed = bookingSchema.safeParse({propertyId, checkInDate, checkOutDate})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  // ⚠️ Прошедшие даты. Проверки не было вовсе: схема сверяла только вид
  // `ГГГГ-ММ-ДД` и что выезд позже заезда. Даты сравниваются строками — они
  // одного вида и одной длины, так что это честное сравнение календаря.
  if (parsed.data.checkInDate < bakuToday()) {
    return {success: false, error: 'past-dates'}
  }

  const [property, profile] = await Promise.all([
    getProperty(parsed.data.propertyId),
    getUserProfile(actor.uid)
  ])
  if (!property) return {success: false, error: 'property-not-found'}

  // ⚠️ Бронь только того, что стоит на витрине. Проверки не было: бронь
  // проходила на черновик, на ждущее модерации и на скрытое объявление —
  // владелец получал заявку на то, чего ещё никто не видел.
  if (property.status !== 'active') {
    return {success: false, error: 'not-on-display'}
  }

  const nights = Math.round(
    (new Date(parsed.data.checkOutDate).getTime() - new Date(parsed.data.checkInDate).getTime()) /
      86_400_000
  )
  if (nights <= 0) return {success: false, error: 'invalid-dates'}

  // ⚠️ Верхней границы срока НЕ БЫЛО, и это была дыра, а не недоделка. Заявка с
  // 2026-12-25 по 2099-12-31 закрывала календарь объявления на семьдесят три
  // года: ожидающая заявка занимает даты. По запросу на объявление — и закрыта
  // вся площадка. Пункт 11 аудита.
  if (nights > MAX_NIGHTS) {
    return {success: false, error: 'too-many-nights'}
  }

  // ⚠️ Цена считается ЗДЕСЬ, по документу объявления. В приложении её считал
  // телефон и присылал готовой — вместе с числом ночей. Складывалось скверно:
  // заявка объявляла себя однодневной за один манат, а календарь закрывала на
  // семьдесят лет, и владелец в списке видел обычную бронь. Пункт 10 аудита.
  const totalPrice = nights * property.price.daily

  try {
    const booking = await runTransaction(async transaction => {
      const existing = await transaction.query<Booking>('bookings', {
        where: [
          ['propertyId', '==', parsed.data.propertyId],
          ['status', 'in', ['approved', 'pending']]
        ]
      })

      // Сколько своих заявок человек уже держит на этом объявлении.
      const ownPending = existing.filter(
        booking => booking.userId === actor.uid && booking.status === 'pending'
      ).length
      if (ownPending >= MAX_PENDING_PER_PROPERTY) {
        throw new BookingRefusal('too-many-pending')
      }

      // Пересечение дат — ВНУТРИ транзакции, по её снимку. В приложении это был
      // запрос перед записью, и между ними оставалась щель: две заявки на одни
      // даты, отправленные в одну секунду, проходили обе.
      const proposedIn = new Date(parsed.data.checkInDate).getTime()
      const proposedOut = new Date(parsed.data.checkOutDate).getTime()
      for (const other of existing) {
        const otherIn = new Date(other.checkInDate).getTime()
        const otherOut = new Date(other.checkOutDate).getTime()
        if (proposedIn < otherOut && proposedOut > otherIn) {
          throw new BookingRefusal('booking-conflict')
        }
      }

      const bookingId = generateDocumentId()
      const data = {
        propertyId: parsed.data.propertyId,
        userId: actor.uid,
        ownerId: property.ownerId || '',
        userName: profile?.name || 'User',
        userEmail: actor.email || '',
        userPhone: profile?.phone || '',
        checkInDate: parsed.data.checkInDate,
        checkOutDate: parsed.data.checkOutDate,
        nights,
        totalPrice,
        status: 'pending' as const,
        createdAt: new Date().toISOString()
      }
      transaction.set('bookings', bookingId, data)
      return {id: bookingId, ...data}
    })

    revalidateTag(`property:${property.id}`, 'max')
    return {success: true, booking}
  } catch (error) {
    if (error instanceof BookingRefusal) return {success: false, error: error.reason}
    return {success: false, error: 'unknown'}
  }
}

/**
 * Отказ по существу, выброшенный изнутри транзакции.
 *
 * ⚠️ Именно исключением, а не возвратом: транзакцию надо оборвать, иначе её
 * записи уйдут в базу. Причина несётся полем, чтобы наверху её не пришлось
 * угадывать по тексту.
 */
class BookingRefusal extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'BookingRefusal'
  }
}
