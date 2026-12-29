import {getSession} from '@/lib/auth/session'
import {verifyIdToken} from '@/lib/auth/id-token'
import {notify, type NotifyRequest} from '@/lib/notifications/notify'
import type {Language} from '@birklik/core/types'

/**
 * Рассылка уведомлений о брони и о модерации.
 *
 * Зачем этот адрес нужен — разобрано в шапке `@/lib/notifications/notify`:
 * короче говоря, `title` и `message` приходили произвольной строкой прямо из
 * браузера в чужую ленту. Пункт 22 аудита 2026-12-24.
 *
 * Личность читается ДВУМЯ способами, и оба обязательны: у кабинета на сайте это
 * сессионная кука, у приложения — токен входа в заголовке. Сейчас приложение
 * уведомлений не создаёт вовсе, но адрес один на обе площадки намеренно — чтобы
 * вторая реализация не завелась снова, как это было с бронью.
 */

const TYPES: ReadonlyArray<NotifyRequest['type']> = [
  'bookingApproved',
  'bookingRejected',
  'cancellationApproved',
  'cancellationRejected',
  'cancellationRequest',
  'listingRejected'
]

export async function POST(request: Request): Promise<Response> {
  const session = await getSession()
  const actor = session
    ? {uid: session.uid, moderator: session.moderator}
    : await verifyIdToken(request).then(claims =>
        claims ? {uid: claims.uid, moderator: claims.moderator} : null
      )

  if (!actor) {
    return Response.json({success: false, error: 'not-authenticated'}, {status: 401})
  }

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return Response.json({success: false, error: 'invalid-input'}, {status: 400})
  }

  // ⚠️ Вид сверяется со списком ЗДЕСЬ, до разбора. Без этого в `notify` уехала
  // бы любая строка, и отказ пришёл бы уже из таблицы текстов — то есть по
  // случайной причине, а не по существу.
  const type = String(body.type ?? '') as NotifyRequest['type']
  if (!TYPES.includes(type)) {
    return Response.json({success: false, error: 'invalid-input'}, {status: 400})
  }

  const result = await notify(actor, {
    type,
    bookingId: String(body.bookingId ?? ''),
    propertyId: String(body.propertyId ?? ''),
    language: String(body.language ?? 'az') as Language,
    rejectionReason: typeof body.rejectionReason === 'string' ? body.rejectionReason : ''
  } as NotifyRequest)

  if (result.success) return Response.json(result)

  // «Не вправе» — отдельным кодом, а не общим отказом: это не кривая просьба, а
  // попытка уведомить того, кого уведомлять не положено, и в журнале воркера
  // такое должно отличаться от опечатки в запросе.
  const status = result.error === 'not-entitled' ? 403 : 400
  return Response.json(result, {status})
}
