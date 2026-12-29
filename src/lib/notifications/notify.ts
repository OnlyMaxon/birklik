import 'server-only'
import {getDoc, addDoc} from '@/lib/firebase/firestore-rest'
import type {Booking, Language, Property} from '@birklik/core/types'

/**
 * Уведомления о брони и о модерации — только через сервер.
 *
 * ## Зачем появилось
 *
 * Лента уведомлений лежит в `users/{uid}/notifications`, и правила Firestore
 * разрешали писать в ЧУЖУЮ ленту любому вошедшему. Сделано это было намеренно —
 * уведомления рассылал браузер: владельцу о брони, гостю об ответе, модератору
 * о жалобе, — и проверка в правилах есть, причём неглупая: документ обязан
 * признавать своего адресата.
 *
 * ⚠️ Но `title` и `message` оставались ПРОИЗВОЛЬНОЙ строкой. Любой вошедший мог
 * положить кому угодно текст вида «ваш аккаунт заблокирован, подтвердите данные
 * по ссылке» — и тот пришёл бы в настоящую ленту, с настоящим значком, рядом с
 * настоящими уведомлениями. Разметка не исполняется (React печатает текстом),
 * то есть это выманивание и спам, не внедрение кода. Пункт 22 аудита
 * 2026-12-24.
 *
 * ## Что здесь решается, а что нет
 *
 * Сервер решает ДВА вопроса, и ни один из них нельзя задать правилам:
 *
 *  1. **Вправе ли этот человек уведомлять этого.** Правила Firestore сверить
 *     такое не могут: нужно прочитать саму бронь и сравнить, кто в ней владелец,
 *     а кто гость. Здесь это обычный запрос.
 *  2. **Какой будет текст.** Он больше не приходит снаружи вовсе — собирается
 *     ниже по виду уведомления. Присылается только вид, бронь и язык.
 *
 * ⚠️ Язык берётся у ОТПРАВИТЕЛЯ, и это не недосмотр, а сохранение прежнего
 * поведения: язык получателя мы нигде не храним. Так было и раньше, когда текст
 * собирал браузер.
 *
 * ## Почему приложение сюда не ходит
 *
 * Оно не создаёт уведомлений вовсе — ни одна сборка не создавала (проверено по
 * шестидесяти коммитам). Его уведомления рождаются из триггеров: бронь поднимает
 * `onBookingCreated`, остальное — серверные обработчики. Поэтому правила можно
 * сузить сразу, не дожидаясь новой сборки, в отличие от правил по самим броням.
 *
 * ⚠️ Чего здесь НЕТ и быть не должно: рассылки пуша. Её делает триггер
 * `onNotificationCreated` по самому документу — иначе пуш пришлось бы слать из
 * двух мест и он приходил бы дважды.
 */

export type NotifyRefusal =
  | 'invalid-input'
  | 'booking-not-found'
  | 'property-not-found'
  | 'not-entitled'

export type NotifyResult = {success: true} | {success: false; error: NotifyRefusal}

export interface NotifyActor {
  uid: string
  moderator?: boolean
}

export type NotifyRequest =
  | {type: 'bookingApproved'; bookingId: string; language: Language}
  | {type: 'bookingRejected'; bookingId: string; language: Language; rejectionReason?: string}
  | {type: 'cancellationApproved'; bookingId: string; language: Language}
  | {type: 'cancellationRejected'; bookingId: string; language: Language}
  | {type: 'cancellationRequest'; bookingId: string; language: Language}
  | {type: 'listingRejected'; propertyId: string; language: Language; rejectionReason: string}

/**
 * Предел на причину отказа.
 *
 * ⚠️ Причину пишет человек — владелец или модератор, — и она единственное, что
 * доезжает до чужой ленты СВОИМИ словами. Поэтому длина ограничена: без предела
 * в уведомление влезает целая страница текста, а документ объявления уже знаком
 * с этой бедой (пункт 5 аудита).
 */
const MAX_REASON = 500

/** Тексты по видам. Раньше те же самые тройки стояли в разметке кабинета. */
const TEXTS: Record<NotifyRequest['type'], Record<Language, {title: string; message: string}>> = {
  bookingApproved: {
    az: {title: '✅ Müraciətiniz qəbul edildi!', message: 'Sizin bölmə sahibi tərəfindən qəbul edildi'},
    en: {title: '✅ Your booking is approved!', message: 'Your booking has been approved by the property owner'},
    ru: {title: '✅ Ваше бронирование принято!', message: 'Ваше бронирование одобрено владельцем'}
  },
  bookingRejected: {
    az: {title: '❌ Sizin bölmə rədd edildi', message: 'Əmlak sahibi sizin bölmə sorğunuzu rədd etdi'},
    en: {title: '❌ Your booking was rejected', message: 'The property owner declined your booking request'},
    ru: {title: '❌ Ваше бронирование отклонено', message: 'Владелец отклонил ваш запрос на бронирование'}
  },
  cancellationApproved: {
    az: {title: 'Rezervasiya ləğv edildi', message: 'Sahib ləğv sorğunuzu təsdiqlədi'},
    en: {title: 'Booking cancelled', message: 'The owner approved your cancellation request'},
    ru: {title: 'Бронирование отменено', message: 'Владелец подтвердил вашу отмену'}
  },
  cancellationRejected: {
    az: {title: 'Ləğv rədd edildi', message: 'Sahib rezervasiyanı qüvvədə saxladı'},
    en: {title: 'Cancellation declined', message: 'The owner kept your booking active'},
    ru: {title: 'Отмена отклонена', message: 'Владелец оставил бронирование в силе'}
  },
  cancellationRequest: {
    az: {title: '❌ Ləğv sorğusu', message: 'Qonaq rezervasiyasını ləğv etməyi xahiş etdi'},
    en: {title: '❌ Cancellation Request', message: 'The guest requested to cancel their booking'},
    ru: {title: '❌ Запрос на отмену', message: 'Гость просит отменить бронирование'}
  },
  listingRejected: {
    az: {title: 'Elan rədd edildi', message: 'Elanınız rədd edildi'},
    en: {title: 'Listing Rejected', message: 'Your listing has been rejected'},
    ru: {title: 'Объявление отклонено', message: 'Ваше объявление было отклонено'}
  }
}

const LANGUAGES: ReadonlyArray<Language> = ['az', 'en', 'ru']

/** Заголовок объявления одной строкой — тем же правилом, что и на витрине. */
function propertyTitle(property: Property | null, language: Language): string {
  const title = property?.title
  if (!title) return ''
  return title[language] || title.az || title.en || ''
}

export async function notify(actor: NotifyActor, request: NotifyRequest): Promise<NotifyResult> {
  const language = LANGUAGES.includes(request.language) ? request.language : 'az'
  const text = TEXTS[request.type]?.[language]
  if (!text) return {success: false, error: 'invalid-input'}

  const reason =
    'rejectionReason' in request && typeof request.rejectionReason === 'string'
      ? request.rejectionReason.trim().slice(0, MAX_REASON)
      : ''

  if (request.type === 'listingRejected') {
    // ⚠️ Отклонить объявление вправе только модератор. Раньше это держалось на
    // том, что кнопка показана лишь ему: сам запрос мог отправить кто угодно.
    if (!actor.moderator) return {success: false, error: 'not-entitled'}
    if (!request.propertyId) return {success: false, error: 'invalid-input'}
    if (!reason) return {success: false, error: 'invalid-input'}

    const property = await getDoc<Property>('properties', request.propertyId)
    if (!property?.ownerId) return {success: false, error: 'property-not-found'}

    await write(property.ownerId, {
      type: 'listingRejected',
      title: text.title,
      message: `${text.message}: ${reason}`,
      propertyId: request.propertyId,
      propertyTitle: propertyTitle(property, language),
      rejectionReason: reason,
      relatedId: request.propertyId
    })
    return {success: true}
  }

  if (!request.bookingId) return {success: false, error: 'invalid-input'}
  const booking = await getDoc<Booking>('bookings', request.bookingId)
  if (!booking) return {success: false, error: 'booking-not-found'}

  // Кто кого вправе уведомлять. Запрос отмены идёт ОТ ГОСТЯ владельцу, всё
  // остальное — от владельца гостю; модератор может и то и другое, он разбирает
  // чужие брони по роду занятий.
  const guestToOwner = request.type === 'cancellationRequest'
  const sender = guestToOwner ? booking.userId : booking.ownerId
  const recipient = guestToOwner ? booking.ownerId : booking.userId
  if (!recipient) return {success: false, error: 'booking-not-found'}
  if (actor.uid !== sender && !actor.moderator) {
    return {success: false, error: 'not-entitled'}
  }

  const property = booking.propertyId
    ? await getDoc<Property>('properties', booking.propertyId)
    : null

  const shared = {
    bookingId: request.bookingId,
    propertyId: booking.propertyId || '',
    checkInDate: booking.checkInDate || '',
    checkOutDate: booking.checkOutDate || '',
    relatedId: request.bookingId
  }

  if (request.type === 'cancellationRequest') {
    await write(recipient, {
      ...shared,
      type: 'cancellationRequest',
      title: text.title,
      message: text.message,
      // Имя и почта гостя — чтобы владельцу было с кем связаться. Берутся из
      // самой брони, а не из запроса: прислать сюда чужое имя больше нельзя.
      requesterName: booking.userName || '',
      requesterEmail: booking.userEmail || '',
      relatedUserId: booking.userId || '',
      relatedUserName: booking.userName || ''
    })
    return {success: true}
  }

  await write(recipient, {
    ...shared,
    type: request.type,
    title: text.title,
    message: reason && request.type === 'bookingRejected' ? `${text.message}: ${reason}` : text.message,
    propertyTitle: propertyTitle(property, language),
    ...(request.type === 'bookingApproved' || request.type === 'bookingRejected'
      ? {ownerName: property?.owner?.name || ''}
      : {}),
    ...(request.type === 'bookingRejected' && reason ? {rejectionReason: reason} : {})
  })
  return {success: true}
}

/**
 * ⚠️ `read: false` ставится ЗДЕСЬ, а не приходит снаружи. Правила требовали
 * этого от клиента, и требование было верным: уведомление, рождённое
 * прочитанным, не всплывёт ни значком, ни счётчиком — то есть молча пропадёт.
 */
async function write(userId: string, data: Record<string, unknown>): Promise<void> {
  await addDoc(`users/${userId}/notifications`, {
    ...data,
    userId,
    read: false,
    createdAt: new Date().toISOString()
  })
}
