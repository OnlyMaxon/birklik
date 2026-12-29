import {verifyIdToken} from '@/lib/auth/id-token'
import {createBooking} from '@/app/property/[id]/lib/booking'
import {getPropertyBookingsForAvailability} from '@/app/property/[id]/queries'

/**
 * Бронирование из мобильного приложения.
 *
 * ## Зачем появился
 *
 * Приложение писало бронь ПРЯМО В FIRESTORE с телефона, и из этого следовало
 * сразу четыре находки аудита 2026-12-24:
 *
 * - `nights` и `totalPrice` считались на устройстве и приезжали готовыми.
 *   Правила Firestore сверяют только наличие ключей — арифметики с датами и
 *   чтения цены объявления они не умеют (пункт 10);
 * - у срока не было верхней границы: заявка с 2026-12-25 по 2099-12-31
 *   закрывала календарь на семьдесят три года, а ожидающая заявка занимает даты
 *   (пункт 11);
 * - чтобы показать занятые даты, приложению приходилось читать ЧУЖИЕ брони
 *   целиком — поэтому `bookings` открыты на чтение любому вошедшему, вместе с
 *   именем, почтой и телефоном каждого гостя (пункт 12);
 * - проверка занятости шла запросом ПЕРЕД записью, а не внутри транзакции:
 *   между ними щель, и это записано в самом приложении.
 *
 * Устроено так же, как соседние `comments`, `ratings` и `report`: логика общая
 * с сайтом (`lib/booking.ts`), здесь только проверка, кто пришёл. У браузера
 * это сессионная кука, у приложения — токен входа в заголовке.
 *
 * ## GET — занятые даты
 *
 * Тем же адресом, и намеренно. Приложению нужны занятые даты, чтобы закрасить
 * календарь; до сих пор оно брало их чтением чужих броней. Здесь отдаются
 * `OccupiedRange` — четыре поля без единого личного, ровно то же, что уже
 * отдаётся странице объявления на сайте.
 *
 * ⚠️ Вход для GET НЕ требуется, и это решение владельца: человек должен видеть
 * занятость до того, как заведёт учётную запись. Личного в ответе нет, а сам
 * факт занятости виден и так — объявление либо свободно, либо нет.
 */

export async function POST(request: Request): Promise<Response> {
  const actor = await verifyIdToken(request)
  if (!actor) {
    return Response.json({success: false, error: 'not-authenticated'}, {status: 401})
  }

  // Неподтверждённая почта — не полноценная учётная запись, как в отзывах.
  if (!actor.emailVerified) {
    return Response.json({success: false, error: 'email-not-verified'}, {status: 403})
  }

  let body: {propertyId?: unknown; checkInDate?: unknown; checkOutDate?: unknown}
  try {
    body = (await request.json()) as typeof body
  } catch {
    return Response.json({success: false, error: 'invalid-input'}, {status: 400})
  }

  const result = await createBooking(
    {uid: actor.uid, email: actor.email},
    String(body.propertyId ?? ''),
    String(body.checkInDate ?? ''),
    String(body.checkOutDate ?? '')
  )

  // Отказ по существу — 400: вход состоялся, просто просьба негодная. Коды
  // причин разбирает приложение: занято, срок, прошедшие даты, не на витрине.
  return Response.json(result, {status: result.success ? 200 : 400})
}

export async function GET(request: Request): Promise<Response> {
  const propertyId = new URL(request.url).searchParams.get('propertyId')
  if (!propertyId) {
    return Response.json({success: false, error: 'invalid-input'}, {status: 400})
  }

  try {
    const occupied = await getPropertyBookingsForAvailability(propertyId)
    return Response.json(
      {success: true, occupied},
      // ⚠️ `no-store` обязателен: даты занятости меняются с каждой бронью, а
      // показанный из кэша свободный промежуток — это отказ на самом последнем
      // шаге, когда человек уже выбрал даты.
      {headers: {'Cache-Control': 'no-store'}}
    )
  } catch (error) {
    console.error('[Booking] Не удалось прочитать занятые даты:', propertyId, error)
    // Отказ отдаётся честно, а не пустым списком: пустой список означал бы
    // «свободно всё», и человек упёрся бы в отказ уже при отправке заявки.
    return Response.json({success: false, error: 'lookup-failed'}, {status: 502})
  }
}
