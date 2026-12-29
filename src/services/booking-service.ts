import { db } from '../lib/firebase/client'
import { collection, doc, query, where, getDocs, getDoc, updateDoc, deleteDoc } from 'firebase/firestore'
import { Booking, Language } from '@birklik/core/types'
import * as logger from './logger'

const COLLECTION_NAME = 'bookings'

// Custom error for booking conflicts
export class BookingConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BookingConflictError'
  }
}

// createBooking удалена (2026-08-31): бронь создаёт серверный экшен
// createBookingAction. Здесь же жила известная гонка — getDocs внутри
// runTransaction, то есть чтения вне снапшота транзакции.

// getPropertyBookings удалена: страница объявления берёт брони через
// getPropertyBookingsForAvailability на сервере.

// checkBookingConflict удалена: пересечение дат проверяет сервер при создании
// брони и editBooking при правке.

/**
 * Retrieve all bookings made by a specific user
 * @param {string} userId - User Firestore ID
 * @returns {Promise<Booking[]>} Array of bookings created by the user
 * @throws {Error} On Firestore query failure
 * @example
 * const myBookings = await getUserBookings('user_123')
 */
export const getUserBookings = async (userId: string): Promise<Booking[]> => {
  try {
    const q = query(
      collection(db, COLLECTION_NAME),
      where('userId', '==', userId)
    )
    const snapshot = await getDocs(q)

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...(doc.data() as Omit<Booking, 'id'>)
    }))
  } catch (error) {
    logger.error('Error getting user bookings:', error)
    return []
  }
}

/**
 * Retrieve every booking in the system for the moderation view
 * Sorting happens in memory: an orderBy('createdAt') would silently drop
 * documents that lack the field.
 * @returns {Promise<Booking[]>} All bookings, newest first
 * @example
 * const bookings = await getAllBookings()
 */
export const getAllBookings = async (): Promise<Booking[]> => {
  try {
    const snapshot = await getDocs(collection(db, COLLECTION_NAME))

    return snapshot.docs
      .map(doc => ({
        id: doc.id,
        ...(doc.data() as Omit<Booking, 'id'>)
      }))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  } catch (error) {
    logger.error('Error getting all bookings:', error)
    return []
  }
}

/**
 * Cancel and delete a booking
 * @param {string} bookingId - Booking Firestore document ID
 * @returns {Promise<boolean>} True on success, false on failure
 * @throws {Error} On Firestore delete failure
 * @example
 * const cancelled = await cancelBooking('booking_555')
 */
export const cancelBooking = async (
  bookingId: string,
  // ⚠️ Язык понадобился здесь потому, что текст уведомления теперь собирает
  // сервер, а не эта функция. Раньше заголовок был зашит по-английски — то есть
  // азербайджанец получал «Cancellation Request». Пункт 22 аудита 2026-12-24.
  language: Language = 'az'
): Promise<{success: boolean; status?: 'cancelled' | 'cancellation_requested'}> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, bookingId)
    const booking = await getDoc(docRef)

    if (!booking.exists()) {
      return { success: false }
    }

    const bookingData = booking.data() as Booking

    if (bookingData.status === 'pending') {
      await updateDoc(docRef, { status: 'cancelled' })
      return { success: true, status: 'cancelled' }
    }

    // ⚠️ Отдельного документа запроса БОЛЬШЕ НЕТ. Настоящее состояние и раньше
    // жило в самой брони — `status: 'cancellation_requested'`, — а сайт вдобавок
    // заводил запись в `cancellationRequests` с именем и почтой гостя внутри.
    // Читателей у той коллекции не было ни на одной площадке: её только
    // записывали и подчищали, а в боевой базе так осело 52 висящих документа,
    // пока их не убрали. Приложение её не создавало вовсе. Замер 24.12.2026: 0
    // документов — то есть переносить было нечего. Пункт 23 аудита.
    const { sendNotification } = await import('./notifications-service')

    // Статус брони помечается сразу. Раньше запрос создавался, а сама бронь
    // оставалась 'approved': гость видел «Запрос отправлен» только до
    // перезагрузки, после неё бронь снова выглядела обычной подтверждённой, и
    // владелец в своём списке ничего особенного не замечал.
    await updateDoc(docRef, { status: 'cancellation_requested' })

    // Имя и почту просящего сервер берёт из самой брони — прислать сюда чужое
    // имя больше нельзя.
    await sendNotification({kind: 'cancellationRequest', language, bookingId})

    return { success: true, status: 'cancellation_requested' }
  } catch (error) {
    logger.error('Error cancelling booking:', error)
    return { success: false }
  }
}

// hasUserBookedProperty удалена: одноимённая проверка живёт в
// property/[id]/queries.ts и работает на сервере.

/**
 * Accept a pending booking request
 * @param {string} bookingId - Booking Firestore document ID
 * @returns {Promise<Booking | null>} Updated booking with approved status, or null on failure
 */
export const acceptBooking = async (bookingId: string): Promise<Booking | null> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, bookingId)
    const bookingSnap = await getDoc(docRef)

    if (!bookingSnap.exists()) {
      logger.error('Booking not found')
      return null
    }

    const now = new Date().toISOString()
    const existing = bookingSnap.data() as Omit<Booking, 'id'>

    // Пересечение с уже подтверждённой бронью. Проверки здесь не было вовсе, а
    // при этом потоке несколько заявок на одну неделю — обычное дело: бронь ни к
    // чему не обязывает, и интерес проявляют сразу несколько человек. Владелец
    // мог подтвердить двоих подряд, и оба гостя считали дом своим.
    //
    // Сравниваются только подтверждённые: ожидающие заявки друг другу не мешают,
    // в том и смысл — владелец выбирает из них одну.
    const approved = await getDocs(
      query(
        collection(db, COLLECTION_NAME),
        where('propertyId', '==', existing.propertyId),
        where('status', '==', 'approved')
      )
    )

    const clashes = approved.docs.some(other => {
      if (other.id === bookingId) return false
      const rival = other.data() as Omit<Booking, 'id'>
      return existing.checkInDate < rival.checkOutDate && existing.checkOutDate > rival.checkInDate
    })

    if (clashes) {
      throw new BookingConflictError('These dates are already approved for another guest')
    }

    await updateDoc(docRef, { status: 'approved', approvedAt: now })

    return { id: bookingSnap.id, ...existing, status: 'approved', approvedAt: now }
  } catch (error) {
    // Пересечение — осмысленный отказ, а не сбой: пробрасываем, чтобы владелец
    // увидел причину и не гадал.
    if (error instanceof BookingConflictError) throw error
    logger.error('Error accepting booking:', error)
    return null
  }
}

/**
 * Reject a pending booking request
 * @param {string} bookingId - Booking Firestore document ID
 * @param {string} reason - Optional rejection reason
 * @returns {Promise<Booking | null>} Updated booking with rejected status, or null on failure
 */
export const rejectBooking = async (bookingId: string, reason?: string): Promise<Booking | null> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, bookingId)
    const bookingSnap = await getDoc(docRef)

    if (!bookingSnap.exists()) {
      logger.error('Booking not found')
      return null
    }

    const now = new Date().toISOString()
    const existing = bookingSnap.data() as Omit<Booking, 'id'>
    const rejectionReason = reason || 'No reason provided'

    await updateDoc(docRef, { status: 'rejected', rejectedAt: now, rejectionReason })

    return { id: bookingSnap.id, ...existing, status: 'rejected', rejectedAt: now, rejectionReason }
  } catch (error) {
    logger.error('Error rejecting booking:', error)
    return null
  }
}

/**
 * Edit booking dates for approved bookings (owner/user editing)
 * @param {string} bookingId - Booking Firestore document ID
 * @param {Object} updates - Fields to update (checkInDate, checkOutDate, etc)
 * @returns {Promise<Booking | null>} Updated booking, or null on failure
 */
export const editBooking = async (
  bookingId: string,
  updates: Partial<Booking>
): Promise<Booking | null> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, bookingId)
    const bookingSnap = await getDoc(docRef)

    if (!bookingSnap.exists()) {
      logger.error('Booking not found')
      return null
    }

    // ⚠️ Принимаются ТОЛЬКО даты. `nights` и `totalPrice` в этом списке стояли,
    // и это была та же беда, что в пункте 10: срок и деньги приезжали готовыми
    // от вызывающего, а правила Firestore разрешают модератору менять ровно эти
    // четыре ключа, НЕ сверяя их между собой (`firestore.rules`). Выходило, что
    // бронь можно было объявить однодневной за один манат, растянув её на
    // месяц. Слабее пункта 10 лишь тем, что сюда допущены только владелец
    // объявления и модератор. Пункт 19 аудита 2026-12-24.
    //
    // Срок и сумма считаются ниже, от дат, и перебить их снаружи нельзя.
    const allowedFields = ['checkInDate', 'checkOutDate']
    const filteredUpdates = Object.fromEntries(
      Object.entries(updates).filter(([key]) => allowedFields.includes(key))
    )

    if (Object.keys(filteredUpdates).length === 0) {
      logger.error('No valid fields to update')
      return null
    }

    const existing = bookingSnap.data() as Omit<Booking, 'id'>

    // Проверка пересечения с другими бронями объекта. Её не было вовсе: владелец
    // мог передвинуть подтверждённую бронь ровно на те даты, которые уже заняты
    // другой бронью, и обе оставались в силе.
    const checkInDate = (filteredUpdates.checkInDate as string | undefined) ?? existing.checkInDate
    const checkOutDate = (filteredUpdates.checkOutDate as string | undefined) ?? existing.checkOutDate

    if (checkOutDate <= checkInDate) {
      logger.error('Booking checkout must be after checkin')
      return null
    }

    const siblings = await getDocs(
      query(
        collection(db, COLLECTION_NAME),
        where('propertyId', '==', existing.propertyId),
        where('status', 'in', ['approved', 'pending'])
      )
    )

    // Даты хранятся как 'YYYY-MM-DD', поэтому сравниваются строками напрямую.
    const clashes = siblings.docs.some(sibling => {
      if (sibling.id === bookingId) return false
      const other = sibling.data() as Omit<Booking, 'id'>
      return checkInDate < other.checkOutDate && checkOutDate > other.checkInDate
    })

    if (clashes) {
      throw new BookingConflictError('These dates overlap another booking for this property')
    }

    // Срок и сумма пересчитываются от дат, а не берутся из вызова. Раньше их не
    // трогал никто: интерфейс владельца передаёт только даты, поэтому бронь,
    // растянутую с трёх ночей до семи, база продолжала считать трёхдневной — и
    // по сроку, и по деньгам.
    const nights = Math.round(
      (new Date(checkOutDate).getTime() - new Date(checkInDate).getTime()) / 86_400_000
    )

    filteredUpdates.nights = nights

    // Ставка берётся из самой брони, а не из объявления: цена объявления с тех пор
    // могла измениться, а договаривались по той, что записана здесь.
    //
    // ⚠️ Если пересчитать не от чего — у старой брони нет `nights` или
    // `totalPrice` — сумма остаётся прежней. Это осознанно: выдумать ставку
    // неоткуда, а записать сюда ноль значило бы молча обнулить деньги.
    if (nights !== existing.nights && existing.nights > 0 && typeof existing.totalPrice === 'number') {
      filteredUpdates.totalPrice = Math.round((existing.totalPrice / existing.nights) * nights)
    }

    await updateDoc(docRef, filteredUpdates)

    return { id: bookingSnap.id, ...existing, ...filteredUpdates }
  } catch (error) {
    // Конфликт дат — не сбой, а осмысленный отказ: пробрасываем, чтобы интерфейс
    // объяснил причину, а не показал общее «не удалось».
    if (error instanceof BookingConflictError) throw error
    logger.error('Error editing booking:', error)
    return null
  }
}

/**
 * Ответ владельца на запрос отмены подтверждённой брони.
 *
 * До этого отвечать было нечем: запрос создавался, уведомление уходило, а
 * интерфейса не существовало — в боевой базе так накопилось 52 висящих запроса.
 *
 * @param approve true — бронь отменяется, false — остаётся в силе
 * @returns обновлённая бронь; уведомление гостю шлёт вызывающий код, у него есть язык
 */
export const resolveCancellationRequest = async (
  bookingId: string,
  approve: boolean
): Promise<Booking | null> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, bookingId)
    const snapshot = await getDoc(docRef)
    if (!snapshot.exists()) return null

    const existing = snapshot.data() as Omit<Booking, 'id'>
    if (existing.status !== 'cancellation_requested') {
      logger.warn(`Booking ${bookingId} is not awaiting cancellation`)
      return null
    }

    const status = approve ? ('cancelled' as const) : ('approved' as const)
    await updateDoc(docRef, { status })

    // ⚠️ Закрывать тут больше нечего: состояние целиком в самой брони. Раньше
    // следом правился документ в `cancellationRequests` — коллекция, которую
    // никто не читал. Пункт 23 аудита 2026-12-24.

    return { id: bookingId, ...existing, status }
  } catch (error) {
    logger.error('Error resolving cancellation request:', error)
    return null
  }
}

/**
 * Delete a booking (owner/moderator only)
 * @param {string} bookingId - Booking Firestore document ID
 * @returns {Promise<boolean>} Success status
 */
export const deleteBooking = async (bookingId: string): Promise<boolean> => {
  try {
    // ⚠️ Подчищать связанные запросы отмены больше не нужно: коллекции
    // `cancellationRequests` нет — пункт 23 аудита 2026-12-24. Раньше её поиск
    // стоял прямо здесь и ронял удаление целиком: модератор жал «Удалить
    // бронь», получал permission-denied на запросах отмены, а бронь оставалась
    // на месте. Потом поиск вынесли в отдельную функцию со своим catch, а
    // теперь ушла и она.
    await deleteDoc(doc(db, COLLECTION_NAME, bookingId))
    return true
  } catch (error) {
    logger.error('Error deleting booking:', error)
    return false
  }
}
