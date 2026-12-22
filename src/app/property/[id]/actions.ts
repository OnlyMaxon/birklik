'use server'

import {revalidateTag} from 'next/cache'
import {
  getDoc,
  updateDoc,
  runTransaction,
  generateDocumentId,
  arrayUnion,
  arrayRemove
} from '@/lib/firebase/firestore-rest'
import {getSession, type Session} from '@/lib/auth/session'
import type {Booking, Comment, Property, ReportReason} from '@birklik/core/types'
import {propertyIdSchema, bookingSchema, replySchema} from './validators'
import {getProperty, getUserProfile} from './queries'
import {createNotification} from './lib/create-notification'
import {addComment, addRating, reportComment} from './lib/interactions'

class BookingConflictError extends Error {}

export type ActionResult<T extends object = object> = ({success: true} & T) | {success: false; error: string}

/**
 * Неподтверждённая почта — не полноценная учётная запись.
 *
 * ⚠️ **Почему это понадобилось отдельной проверкой.** До 2026-12-22 вход на
 * сайте давал почти всё. Кабинет `/dashboard` действительно закрыт его
 * `layout.tsx` — но страница объявления ОТКРЫТА ВСЕМ, и оттуда человек с
 * неподтверждённой почтой бронировал жильё, комментировал и выставлял оценки
 * наравне с подтверждёнными. Проверяли её только адреса `/api/property/*`, то
 * есть путь мобильного приложения; серверные экшены сайта — нет. Выходило, что
 * одно и то же действие с телефона отклонялось, а из браузера проходило.
 *
 * ⚠️ В `api/property/comments/route.ts` при этом стоял комментарий «На сайте до
 * комментариев такой человек не доходит: его удерживает экран подтверждения».
 * Это было неправдой: экран удерживает только кабинет.
 *
 * В боевой базе на день правки: 296 учётных записей, у 97 почта не
 * подтверждена. Запрет при этом не отнял ни одной живой сделки — ни одной
 * брони от них не было, объявление было одно.
 *
 * ⚠️ Проверка стоит ЗДЕСЬ, а не только в правилах Firestore: брони и
 * объявления клиент пишет в Firestore сам, а комментарии, оценки и жалобы —
 * сервер под сервис-аккаунтом, которого правила не касаются вообще. Поэтому
 * запрет живёт в двух местах, и оба обязательны. Ровно так же устроен запрет
 * заблокированному — см. шапку `interactions.ts`.
 *
 * @returns готовый отказ или `null`, если действовать можно.
 */
function refusalIfUnverified(session: Session): {success: false; error: string} | null {
  return session.emailVerified ? null : {success: false, error: 'email-not-verified'}
}

export async function createBookingAction(propertyId: string, checkInDate: string, checkOutDate: string): Promise<ActionResult<{booking: Booking}>> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const refusal = refusalIfUnverified(session)
  if (refusal) return refusal

  const parsed = bookingSchema.safeParse({propertyId, checkInDate, checkOutDate})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  const [property, profile] = await Promise.all([getProperty(parsed.data.propertyId), getUserProfile(session.uid)])
  if (!property) return {success: false, error: 'property-not-found'}

  const nights = Math.ceil(
    (new Date(parsed.data.checkOutDate).getTime() - new Date(parsed.data.checkInDate).getTime()) / (24 * 60 * 60 * 1000)
  )
  if (nights <= 0) return {success: false, error: 'invalid-dates'}

  const totalPrice = nights * property.price.daily
  const userName = profile?.name || 'User'

  try {
    const booking = await runTransaction(async transaction => {
      const conflicting = await transaction.query<Booking>('bookings', {
        where: [
          ['propertyId', '==', parsed.data.propertyId],
          ['status', 'in', ['approved', 'pending']]
        ]
      })

      const proposedCheckIn = new Date(parsed.data.checkInDate).getTime()
      const proposedCheckOut = new Date(parsed.data.checkOutDate).getTime()

      for (const existing of conflicting) {
        const existingCheckIn = new Date(existing.checkInDate).getTime()
        const existingCheckOut = new Date(existing.checkOutDate).getTime()
        if (proposedCheckIn < existingCheckOut && proposedCheckOut > existingCheckIn) {
          throw new BookingConflictError()
        }
      }

      const bookingId = generateDocumentId()
      const bookingData = {
        propertyId: parsed.data.propertyId,
        userId: session.uid,
        ownerId: property.ownerId || '',
        userName,
        userEmail: session.email || '',
        userPhone: profile?.phone || '',
        checkInDate: parsed.data.checkInDate,
        checkOutDate: parsed.data.checkOutDate,
        nights,
        totalPrice,
        status: 'pending' as const,
        createdAt: new Date().toISOString()
      }
      transaction.set('bookings', bookingId, bookingData)
      return {id: bookingId, ...bookingData}
    })

    // Уведомление владельцу отсюда БОЛЬШЕ НЕ ШЛЁТСЯ — его рассылает триггер
    // `onBookingCreated` в функциях, по самому документу брони.
    //
    // ⚠️ Причина переезда не в красоте. Бронь из ПРИЛОЖЕНИЯ не доходила до
    // владельца вовсе: `createBooking` там просто клал документ, а эта отправка
    // живёт только на сайте. Плюс с 2026-11-12 о брони узнают и модераторы, а
    // список модераторов обычному гостю закрыт правилами — с клиента его не
    // получить в принципе.
    //
    // ⚠️ Вернуть отправку сюда «на всякий случай» НЕЛЬЗЯ: триггер шлёт то же
    // самое, и владелец получал бы по два уведомления на каждую бронь с сайта.

    revalidateTag(`property:${property.id}`, 'max')
    return {success: true, booking}
  } catch (error) {
    if (error instanceof BookingConflictError) return {success: false, error: 'booking-conflict'}
    return {success: false, error: 'unknown'}
  }
}

export async function toggleFavoriteAction(propertyId: string): Promise<ActionResult<{isFavorited: boolean}>> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const parsedId = propertyIdSchema.safeParse(propertyId)
  if (!parsedId.success) return {success: false, error: 'invalid-input'}

  const property = await getDoc<Property>('properties', parsedId.data)
  if (!property) return {success: false, error: 'property-not-found'}

  const isFavorited = (property.favorites || []).includes(session.uid)

  await updateDoc('properties', parsedId.data, {
    favorites: isFavorited ? arrayRemove(session.uid) : arrayUnion(session.uid)
  })

  if (!isFavorited && property.ownerId && property.ownerId !== session.uid) {
    const profile = await getUserProfile(session.uid)
    const name = profile?.name || 'User'
    await createNotification(property.ownerId, {
      userId: property.ownerId,
      type: 'favorite',
      title: 'New favorite',
      message: `${name} added your property to favorites`,
      read: false,
      propertyId: parsedId.data,
      favoriterName: name,
      relatedId: parsedId.data,
      relatedUserId: session.uid,
      relatedUserName: name
    })
  }

  revalidateTag(`property:${parsedId.data}`, 'max')
  return {success: true, isFavorited: !isFavorited}
}

/**
 * Сам комментарий добавляет `addComment` из `./lib/interactions` — там же, где
 * его добавляет мобильное приложение через `/api/property/comments`. Здесь
 * остаётся только получение вошедшего: у браузера это сессионная кука, у
 * приложения — токен в заголовке.
 */
export async function addCommentAction(propertyId: string, text: string): Promise<ActionResult<{comment: Comment}>> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const refusal = refusalIfUnverified(session)
  if (refusal) return refusal

  return addComment({uid: session.uid}, propertyId, text)
}

export async function deleteCommentAction(propertyId: string, commentId: string): Promise<ActionResult> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const parsedId = propertyIdSchema.safeParse(propertyId)
  if (!parsedId.success) return {success: false, error: 'invalid-input'}

  const property = await getDoc<Property>('properties', parsedId.data)
  if (!property) return {success: false, error: 'property-not-found'}

  const comments = property.comments || []
  const comment = comments.find(c => c.id === commentId)
  if (!comment) return {success: false, error: 'comment-not-found'}
  if (comment.userId !== session.uid && !session.moderator) return {success: false, error: 'forbidden'}

  await updateDoc('properties', parsedId.data, {
    comments: comments.filter(c => c.id !== commentId),
    updatedAt: new Date().toISOString()
  })

  revalidateTag(`property:${parsedId.data}`, 'max')
  return {success: true}
}

export async function addReplyAction(propertyId: string, parentCommentId: string, text: string): Promise<ActionResult<{reply: Comment}>> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const refusal = refusalIfUnverified(session)
  if (refusal) return refusal

  const parsed = replySchema.safeParse({propertyId, parentCommentId, text})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  const [property, profile] = await Promise.all([
    getDoc<Property>('properties', parsed.data.propertyId),
    getUserProfile(session.uid)
  ])
  if (!property) return {success: false, error: 'property-not-found'}

  const comments = property.comments || []
  if (!comments.some(c => c.id === parsed.data.parentCommentId)) {
    return {success: false, error: 'comment-not-found'}
  }

  const newReply: Comment = {
    id: `${Date.now()}_${session.uid}`,
    userId: session.uid,
    userName: profile?.name || 'User',
    userAvatar: profile?.avatar || '',
    text: parsed.data.text,
    createdAt: new Date().toISOString(),
    parentCommentId: parsed.data.parentCommentId
  }

  const updatedComments = comments.map(c =>
    c.id === parsed.data.parentCommentId ? {...c, replies: [...(c.replies || []), newReply]} : c
  )

  await updateDoc('properties', parsed.data.propertyId, {
    comments: updatedComments,
    updatedAt: new Date().toISOString()
  })

  revalidateTag(`property:${parsed.data.propertyId}`, 'max')
  return {success: true, reply: newReply}
}

/** Как и с комментарием: логика общая, здесь только вошедший из куки. */
export async function addRatingAction(propertyId: string, rating: number): Promise<ActionResult> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const refusal = refusalIfUnverified(session)
  if (refusal) return refusal

  return addRating({uid: session.uid}, propertyId, rating)
}

export async function reportCommentAction(
  propertyId: string,
  commentId: string,
  commentText: string,
  reason: ReportReason,
  details?: string
): Promise<ActionResult> {
  const session = await getSession()
  if (!session) return {success: false, error: 'not-authenticated'}

  const refusal = refusalIfUnverified(session)
  if (refusal) return refusal

  // Сама жалоба живёт в `lib/interactions`: её подают и с сайта, и из
  // приложения, и разойтись эти пути не должны. Здесь только личность.
  return reportComment({uid: session.uid}, propertyId, commentId, commentText, reason, details)
}
