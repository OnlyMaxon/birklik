import 'server-only'
import {revalidateTag} from 'next/cache'
import {
  arrayUnion,
  getDoc,
  generateDocumentId,
  queryDocs,
  runTransaction,
  updateDoc
} from '@/lib/firebase/firestore-rest'
import type {Comment, Property, ReportReason} from '@birklik/core/types'
import {commentSchema, ratingSchema, reportCommentSchema} from '../validators'
import {getUserProfile, hasUserBookedProperty} from '../queries'
import {createNotification} from './create-notification'

/**
 * Комментарии и оценки объявления.
 *
 * ⚠️ Вынесено сюда из серверных экшенов, чтобы у сайта и приложения была ОДНА
 * реализация. Раньше логика жила прямо в экшенах и брала вошедшего из
 * сессионной куки — приложению такой вход недоступен, у него токен в заголовке.
 * Скопировать было бы проще всего и хуже всего: два набора правил про то, кто
 * может оценивать и что уходит владельцу в уведомление, разошлись бы незаметно.
 *
 * Поэтому личность передаётся аргументом, а откуда она взялась — забота
 * вызывающего: экшен читает куку, обработчик адреса `/api` проверяет токен.
 *
 * Писать это может только сервер: правила Firestore запрещают клиенту трогать
 * `comments`, `ratings` и `reviews` — раньше через них можно было переписать
 * чужие отзывы и выставить оценку на чужом объявлении.
 */

/**
 * Сколько отзывов выдержит один документ объявления.
 *
 * Считано от предела Firestore в 1 МиБ: отзыв со всеми полями — около 2,2 КБ,
 * значит 200 штук это ≈440 КБ, меньше половины. Остальное место нужно описанию
 * на трёх языках, адресам снимков и карте оценок. Разбор — у места проверки.
 */
const MAX_COMMENTS_PER_PROPERTY = 200

/** Сколько отзывов и ответов оставит один человек одному объявлению. */
const MAX_COMMENTS_PER_USER = 5

export type InteractionResult<T extends object = object> =
  | ({success: true} & T)
  | {success: false; error: string}

export interface Actor {
  uid: string
}

/**
 * Заблокированному модератором общаться нельзя.
 *
 * ⚠️ **Почему проверка здесь, а не в правилах Firestore.** Комментарии и оценки
 * пишет сервер под сервис-аккаунтом — правила его не касаются ВООБЩЕ. Запрет,
 * поставленный только в правилах, заблокированного не остановил бы ни на
 * секунду: он бы продолжал комментировать через эту самую функцию.
 *
 * И наоборот: эта проверка не заменяет правил. Объявления и брони клиент пишет
 * сам, напрямую в Firestore, и до сервера те записи не доходят. Поэтому запрет
 * живёт в двух местах, и оба обязательны.
 *
 * ⚠️ Читается документ человека, а не заявка токена, и это НЕ лень: заявка
 * обновляется при продлении токена, то есть с задержкой до часа, а здесь запрет
 * действует мгновенно. Лишнее чтение документа на комментарий — цена, которую
 * не жаль: комментариев у нас десятки в день, а не десятки в секунду.
 *
 * ⚠️ `getUserProfile` для этого не годится: он возвращает узкий тип для показа
 * и поле `blocked` отбрасывает. Нужен отдельный запрос именно за признаком.
 *
 * ⚠️ Жалоба на комментарий НЕ закрывается намеренно. Это предохранительный
 * клапан: заблокированный всё равно видит площадку, и если он наткнулся на
 * настоящую грязь, пусть сообщит. Повторные жалобы на одно и то же уже
 * отсекаются проверкой в `reportComment`.
 */
export async function blockedRefusal(uid: string): Promise<{success: false; error: string} | null> {
  const user = await getDoc<{blocked?: boolean}>('users', uid)
  return user?.blocked === true ? {success: false, error: 'blocked'} : null
}

/**
 * Хватит ли документу места на ещё один отзыв или ответ.
 *
 * ⚠️⚠️ **Это не борьба со спамом, а защита самого документа.** Отзывы лежат
 * массивом ВНУТРИ объявления, а у документа Firestore жёсткий предел — 1 МиБ.
 * Отзыв по схеме допускает 2000 знаков, с полями выходит около 2,2 КБ, то есть
 * примерно 450 штук исчерпывают документ. Дальше он перестаёт принимать записи
 * ВООБЩЕ: правка владельцем, модерация, `applyPaidTier` после оплаты,
 * `applyBoostPackage`, даже отметка «в избранном». Деньги списаны — тариф
 * поставить некуда.
 *
 * Пределов не было никаких: ни на число, ни на одного человека. Оценку ставит
 * только проживавший, а отзыв писал кто угодно и сколько угодно раз.
 * Аудит 2026-12-24, пункт 5.
 *
 * ⚠️ Считаются И ОТВЕТЫ: они лежат в том же массиве, вложенными в отзыв, и вес
 * документа растят так же. Проверка общая для обоих путей — `addComment` здесь
 * и `addReplyAction` в `actions.ts`, — потому что пока она жила в одном, второй
 * шёл мимо. Ровно так же получилось с подписью платежа.
 *
 * ⚠️ Отказ возвращается КОДОМ, а не пустотой: интерфейс обязан назвать причину.
 * Молча не сработавшая кнопка — это уже случившаяся беда (HEIC в подаче).
 */
export function commentCapacityRefusal(
  comments: Comment[] | undefined,
  uid: string
): {success: false; error: string} | null {
  const all = comments || []
  const total = all.reduce((sum, comment) => sum + 1 + (comment.replies?.length || 0), 0)
  if (total >= MAX_COMMENTS_PER_PROPERTY) {
    return {success: false, error: 'comments-full'}
  }

  const own = all.reduce(
    (sum, comment) =>
      sum +
      (comment.userId === uid ? 1 : 0) +
      (comment.replies || []).filter(reply => reply.userId === uid).length,
    0
  )
  if (own >= MAX_COMMENTS_PER_USER) {
    return {success: false, error: 'comment-limit-user'}
  }

  return null
}

export async function addComment(
  actor: Actor,
  propertyId: string,
  text: string
): Promise<InteractionResult<{comment: Comment}>> {
  const parsed = commentSchema.safeParse({propertyId, text})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  const refused = await blockedRefusal(actor.uid)
  if (refused) return refused

  const [property, profile] = await Promise.all([
    getDoc<Property>('properties', parsed.data.propertyId),
    getUserProfile(actor.uid)
  ])
  if (!property) return {success: false, error: 'property-not-found'}

  // Хватит ли документу места. Проверяется по УЖЕ прочитанному объявлению —
  // лишнего запроса нет. Разбор — в шапке `commentCapacityRefusal`.
  const noRoom = commentCapacityRefusal(property.comments, actor.uid)
  if (noRoom) return noRoom

  const newComment: Comment = {
    id: `${Date.now()}_${actor.uid}`,
    userId: actor.uid,
    userName: profile?.name || 'User',
    userAvatar: profile?.avatar || '',
    text: parsed.data.text,
    createdAt: new Date().toISOString()
  }

  await updateDoc('properties', parsed.data.propertyId, {
    comments: arrayUnion(newComment),
    updatedAt: new Date().toISOString()
  })

  // Себе уведомление не шлём: владелец, комментирующий своё объявление, получил
  // бы письмо от самого себя.
  if (property.ownerId && property.ownerId !== actor.uid) {
    await createNotification(property.ownerId, {
      userId: property.ownerId,
      type: 'comment',
      title: 'New comment',
      message: `${newComment.userName} commented: "${text.slice(0, 50)}${text.length > 50 ? '...' : ''}"`,
      read: false,
      propertyId: parsed.data.propertyId,
      commentId: newComment.id,
      commenterName: newComment.userName,
      commentText: text,
      relatedId: parsed.data.propertyId,
      relatedUserId: actor.uid,
      relatedUserName: newComment.userName
    })
  }

  revalidateTag(`property:${parsed.data.propertyId}`, 'max')
  return {success: true, comment: newComment}
}

export async function addRating(
  actor: Actor,
  propertyId: string,
  rating: number
): Promise<InteractionResult<{rating: number; reviews: number}>> {
  const parsed = ratingSchema.safeParse({propertyId, rating})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  const refused = await blockedRefusal(actor.uid)
  if (refused) return refused

  // Оценивать может только тот, кто здесь останавливался. Иначе оценки
  // превращаются в способ свести счёты с чужим объявлением.
  const hasBooked = await hasUserBookedProperty(actor.uid, parsed.data.propertyId)
  if (!hasBooked) return {success: false, error: 'not-booked'}

  const property = await getDoc<{ratings?: Record<string, number>; ownerId?: string}>(
    'properties',
    parsed.data.propertyId
  )
  if (!property) return {success: false, error: 'property-not-found'}

  // Оценки хранятся картой «кто → сколько», а не списком: так повторная оценка
  // заменяет прежнюю, а не добавляет вторую от того же человека.
  const ratings = {...(property.ratings || {}), [actor.uid]: parsed.data.rating}
  const values = Object.values(ratings)
  const average = values.reduce((a, b) => a + b, 0) / values.length
  const rounded = Math.round(average * 10) / 10

  await updateDoc('properties', parsed.data.propertyId, {
    ratings,
    rating: rounded,
    reviews: values.length,
    updatedAt: new Date().toISOString()
  })

  if (property.ownerId) {
    const profile = await getUserProfile(actor.uid)
    const name = profile?.name || 'User'
    await createNotification(property.ownerId, {
      userId: property.ownerId,
      type: 'rating',
      title: `${parsed.data.rating} stars`,
      message: `${name} rated your property ${parsed.data.rating} stars`,
      read: false,
      propertyId: parsed.data.propertyId,
      raterName: name,
      ratingValue: parsed.data.rating,
      relatedId: parsed.data.propertyId,
      relatedUserId: actor.uid,
      relatedUserName: name
    })
  }

  revalidateTag(`property:${parsed.data.propertyId}`, 'max')
  return {success: true, rating: rounded, reviews: values.length}
}


/** Повторная жалоба того же человека на тот же отзыв. */
export class DuplicateReportError extends Error {}

/**
 * Жалоба на отзыв.
 *
 * ⚠️ Здесь же, а не в экшене, ровно по той причине, что описана наверху файла:
 * жалобу подают и с сайта, и из приложения. Правило «одна жалоба на отзыв от
 * человека», состав записи и рассылка модераторам обязаны совпадать, иначе
 * очередь модерации начнёт вести себя по-разному в зависимости от того, откуда
 * пришли.
 */
export async function reportComment(
  actor: Actor,
  propertyId: string,
  commentId: string,
  commentText: string,
  reason: ReportReason,
  details?: string
): Promise<InteractionResult> {
  const parsed = reportCommentSchema.safeParse({propertyId, commentId, commentText, reason, details})
  if (!parsed.success) return {success: false, error: 'invalid-input'}

  const profile = await getUserProfile(actor.uid)
  const reportedByName = profile?.name || 'User'

  try {
    const created = await runTransaction(async transaction => {
      const existing = await transaction.query('commentReports', {
        where: [
          ['commentId', '==', parsed.data.commentId],
          ['reportedBy', '==', actor.uid]
        ],
        limit: 1
      })
      if (existing.length > 0) throw new DuplicateReportError()

      const reportId = generateDocumentId()
      const reportData = {
        propertyId: parsed.data.propertyId,
        commentId: parsed.data.commentId,
        commentText: parsed.data.commentText,
        reportedBy: actor.uid,
        reportedByName,
        reason: parsed.data.reason,
        details: parsed.data.details || '',
        createdAt: new Date().toISOString(),
        status: 'open' as const,
        commentDeleted: false
      }
      transaction.set('commentReports', reportId, reportData)
      return {id: reportId, ...reportData}
    })

    // Рассылка модераторам по полю `users.isModerator`. ⚠️ Метка модератора
    // вообще-то живёт в claim токена, поэтому список может быть неполным —
    // поведение прежнее, сохранено как было.
    const moderators = await queryDocs('users', {where: [['isModerator', '==', true]]})
    await Promise.all(
      moderators.map(moderator =>
        createNotification(moderator.id, {
          userId: moderator.id,
          type: 'commentReport',
          title: 'New comment report',
          message: `Report: ${created.reason}. Comment: "${created.commentText.slice(0, 50)}${created.commentText.length > 50 ? '...' : ''}"`,
          read: false,
          reportId: created.id,
          propertyId: created.propertyId,
          commentId: created.commentId,
          reason: created.reason,
          reportedBy: actor.uid,
          relatedId: created.commentId,
          relatedUserId: actor.uid,
          relatedUserName: reportedByName
        })
      )
    )

    return {success: true}
  } catch (error) {
    if (error instanceof DuplicateReportError) return {success: false, error: 'duplicate'}
    return {success: false, error: 'unknown'}
  }
}
