import { db } from '../lib/firebase/client'
import { collection, query, where, getDocs, getCountFromServer, updateDoc, doc, deleteDoc, writeBatch } from 'firebase/firestore'
import { Notification, Language } from '@birklik/core/types'
import * as logger from './logger'

// Удалены как неиспользуемые (2026-08-31): createNotification и обёртки для
// booking/comment/favorite/premium/report/invoice, а также
// getModerationNotificationsCount. Живые уведомления шлют серверные экшены и
// адресные создатели ниже.

const COLLECTION_NAME = 'users'
const NOTIFICATIONS_SUBCOLLECTION = 'notifications'


/**
 * Все уведомления человека, свежие сверху.
 *
 * ⚠️ Порядок считается В ПАМЯТИ, и здесь это важнее, чем в других списках.
 * `orderBy('createdAt')` молча выбрасывает документы без поля сортировки — а
 * счётчик непрочитанных рядом (`getUnreadNotificationsCount`) отбирает по
 * `read == false` и такое уведомление ЗАСЧИТЫВАЕТ. Значок показывал бы
 * «1 непрочитанное», в списке этого уведомления не было бы, и погасить значок
 * человек не смог бы никогда.
 *
 * ⚠️ Сейчас это ружьё заряжено, но не стреляет: `createdAt` ставят все до
 * единого писатели — проверено 28.12.2026 по серверному `notify`, по
 * `create-notification` и по трём местам в функциях. Сортировка в памяти стоит
 * тут не потому, что беда случилась, а потому что цена ей — одна строка, а
 * цена молчаливому расхождению списка со счётчиком — обращение в поддержку,
 * которое нечем объяснить. Та же причина, что в пункте 16 аудита.
 *
 * ⚠️ В приложении так НЕ сделать: там выдача по страницам
 * (`orderBy` + `limitTo`), и в памяти её не пересортируешь.
 */
export const getUserNotifications = async (userId: string): Promise<Notification[]> => {
  try {
    const notificationsRef = collection(db, COLLECTION_NAME, userId, NOTIFICATIONS_SUBCOLLECTION)
    const snapshot = await getDocs(notificationsRef)
    return (snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    })) as Notification[]).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  } catch (error) {
    logger.error('Error getting notifications:', error)
    return []
  }
}

/**
 * Get unread notifications count
 * @param {string} userId - User Firestore ID
 * @returns {Promise<number>} Count of unread notifications
 */
export const getUnreadNotificationsCount = async (userId: string): Promise<number> => {
  try {
    const notificationsRef = collection(db, COLLECTION_NAME, userId, NOTIFICATIONS_SUBCOLLECTION)
    const q = query(notificationsRef, where('read', '==', false))
    // ⚠️ Счёт на сервере, а не выкачивание. Значок в шапке обновляется каждые
    // тридцать секунд, и раньше каждый обход тянул ВСЕ непрочитанные документы
    // целиком — двадцать непрочитанных давали 2400 чтений в час на одну
    // открытую вкладку. Сегодня это дёшево (непрочитанных ноль) и дорожает
    // ровно по мере оживления площадки. Пункт 25 аудита 2026-12-24.
    const snapshot = await getCountFromServer(q)
    return snapshot.data().count
  } catch (error) {
    logger.error('Error getting unread count:', error)
    return 0
  }
}





/**
 * Mark notification as read
 * @param {string} userId - User Firestore ID
 * @param {string} notificationId - Notification ID
 * @returns {Promise<boolean>} True on success, false on error
 */
export const markNotificationAsRead = async (userId: string, notificationId: string): Promise<boolean> => {
  try {
    const notificationRef = doc(db, COLLECTION_NAME, userId, NOTIFICATIONS_SUBCOLLECTION, notificationId)
    await updateDoc(notificationRef, { read: true })
    return true
  } catch (error) {
    logger.error('Error marking notification as read:', error)
    return false
  }
}

/**
 * Пометить прочитанными СРАЗУ ВСЕ — одной отправкой.
 *
 * ⚠️ Раньше кнопка «Всё прочитано» слала по запросу на каждое уведомление:
 * `Promise.all` по списку. При двадцати непрочитанных — двадцать обращений к
 * базе, и каждое со своим ответом. `writeBatch` отправляет до пятисот правок
 * одним обращением. Пункт 29 аудита 2026-12-24; в приложении так было сразу
 * (`markAllAsRead` в его `notifications-service`).
 *
 * ⚠️ Пачка применяется ЦЕЛИКОМ или никак. Раньше отказы были поштучными:
 * половина помечалась, половина нет, и экран честно оставлял непомеченные
 * серыми. Теперь «не вышло» значит «не изменилось НИЧЕГО» — и это честнее для
 * человека: список либо весь прочитан, либо весь как был, промежуточного
 * состояния, которого он не просил, не бывает.
 *
 * ⚠️ Пятьсот — предел самой пачки, а не наша выдумка. Больше пятисот
 * непрочитанных у одного человека не бывало ни разу, но если случится, лишние
 * останутся непрочитанными, а не потеряются: кнопку можно нажать ещё раз.
 */
export const markAllNotificationsAsRead = async (
  userId: string,
  notificationIds: string[]
): Promise<boolean> => {
  if (notificationIds.length === 0) return true

  try {
    const batch = writeBatch(db)
    for (const id of notificationIds.slice(0, 500)) {
      batch.update(doc(db, COLLECTION_NAME, userId, NOTIFICATIONS_SUBCOLLECTION, id), {read: true})
    }
    await batch.commit()
    return true
  } catch (error) {
    logger.error('Не удалось пометить уведомления прочитанными:', error)
    return false
  }
}

/**
 * Delete notification
 * @param {string} userId - User Firestore ID
 * @param {string} notificationId - Notification ID
 * @returns {Promise<boolean>} True on success, false on error
 */
export const deleteNotification = async (userId: string, notificationId: string): Promise<boolean> => {
  try {
    const notificationRef = doc(db, COLLECTION_NAME, userId, NOTIFICATIONS_SUBCOLLECTION, notificationId)
    await deleteDoc(notificationRef)
    return true
  } catch (error) {
    logger.error('Error deleting notification:', error)
    return false
  }
}



/**
 * Уведомление о брони или о модерации — ЧЕРЕЗ СЕРВЕР.
 *
 * ## Что было
 *
 * Здесь жили шесть почти одинаковых создателей, и каждый писал прямо в
 * `users/{чужой-uid}/notifications` из браузера. Правила Firestore это
 * разрешали намеренно, и проверка в них была неглупая — документ обязан
 * признавать своего адресата. Но `title` и `message` оставались ПРОИЗВОЛЬНОЙ
 * строкой: любой вошедший мог положить кому угодно текст вида «ваш аккаунт
 * заблокирован, подтвердите данные по ссылке», и тот пришёл бы в настоящую
 * ленту, с настоящим значком, рядом с настоящими уведомлениями. Пункт 22
 * аудита 2026-12-24.
 *
 * ## Что стало
 *
 * Текст отсюда больше НЕ УХОДИТ вовсе — его собирает сервер по виду
 * уведомления (`src/lib/notifications/notify.ts`). Отсюда уезжают только вид,
 * бронь или объявление, язык и причина отказа, если она есть. Сервер же
 * проверяет право: владелец вправе уведомить своего гостя, гость — своего
 * владельца, модератор — обоих. Правилам такой вопрос не задать, для него надо
 * прочитать саму бронь.
 *
 * ⚠️ Отказ возвращается `false`, а не исключением: уведомление не должно
 * ронять само действие. Бронь уже принята, объявление уже отклонено — и если
 * весть об этом не дошла, в кабинете это видно и так, по статусу.
 */
export type NotifyKind =
  | 'bookingApproved'
  | 'bookingRejected'
  | 'cancellationApproved'
  | 'cancellationRejected'
  | 'cancellationRequest'
  | 'listingRejected'

export interface NotifyPayload {
  kind: NotifyKind
  language: Language
  bookingId?: string
  propertyId?: string
  rejectionReason?: string
}

export const sendNotification = async (payload: NotifyPayload): Promise<boolean> => {
  try {
    const response = await fetch('/api/notifications', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        type: payload.kind,
        language: payload.language,
        bookingId: payload.bookingId ?? '',
        propertyId: payload.propertyId ?? '',
        rejectionReason: payload.rejectionReason ?? ''
      })
    })

    if (!response.ok) {
      // Причину называем: «не вправе» и «брони нет» — разные беды, и первая
      // означает ошибку в коде, а не в данных.
      const body = (await response.json().catch(() => null)) as {error?: string} | null
      logger.error(`Не удалось разослать уведомление ${payload.kind}: ${response.status}`, body?.error)
      return false
    }

    return true
  } catch (error) {
    logger.error(`Не удалось разослать уведомление ${payload.kind}`, error)
    return false
  }
}
