import 'server-only'
import {unstable_cache} from 'next/cache'
import {after} from 'next/server'
import {getDoc, queryDocs, updateDoc, increment, type QueryOptions} from '@/lib/firebase/firestore-rest'
import type {Property, Booking} from '@birklik/core/types'
import {normalizePropertyImageUrls, toImageApiUrl} from '@/lib/images'
import {isOnDisplay, toListItem} from '@/lib/property-list'

type PropertyMetadata = {title?: string; description?: string; image?: string; status?: string}

// Владелец пишет описание в textarea, и переводы строк попадают в базу как
// есть. В мета-теге они выглядят обрывом посреди предложения, а в разметке
// Schema.org — лишним мусором. Схлопываем любые пробельные последовательности
// в один пробел; на самой странице объявления текст остаётся нетронутым.
const singleLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Заголовок и описание хранятся как `{az, en, ru}`; берём первый непустой. */
function localized(value: unknown): string | undefined {
  if (typeof value === 'string') return singleLine(value) || undefined
  if (!value || typeof value !== 'object') return undefined
  const translations = value as Record<string, unknown>
  for (const language of ['az', 'en', 'ru']) {
    const text = translations[language]
    if (typeof text === 'string' && text) return singleLine(text) || undefined
  }
  return undefined
}

// Читается авторизованным клиентом: на Firestore включён App Check, и прямой
// запрос к REST API без токена возвращает 403 — раньше метаданные молча
// оставались пустыми, и соцсети получали страницу без title и картинки.
export const getPropertyMetadata = unstable_cache(
  async (propertyId: string): Promise<PropertyMetadata | null> => {
    const property = await getDoc<{title?: unknown; description?: unknown; images?: unknown; status?: unknown}>(
      'properties',
      propertyId
    )
    if (!property) return null

    const images = Array.isArray(property.images) ? property.images : []
    return {
      title: localized(property.title),
      description: localized(property.description),
      image: typeof images[0] === 'string' ? toImageApiUrl(images[0]) : undefined,
      // Статус нужен метаданным: объявление вне витрины не должно попадать
      // в индекс, даже если кто-то пришёл по прямой ссылке.
      status: typeof property.status === 'string' ? property.status : undefined
    }
  },
  ['property-metadata'],
  {revalidate: 300, tags: ['properties']}
)

// unstable_cache is called per-invocation (not hoisted to module scope) so its `tags`
// can be computed per propertyId — that's what lets a single mutation's
// revalidateTag(`property:<id>`) invalidate exactly this property's cache entry.
export async function getProperty(propertyId: string): Promise<Property | null> {
  const property = await unstable_cache(
    async () => getDoc<Omit<Property, 'id'>>('properties', propertyId),
    ['property', propertyId],
    {revalidate: 30, tags: [`property:${propertyId}`, 'properties']}
  )()
  return property ? withoutOwnerEmail(normalizePropertyImageUrls(property)) : null
}

/**
 * Почта владельца — наружу не уходит.
 *
 * ⚠️ `properties` читаются ВСЕМИ, и это правильно: витрина. Но в документе
 * лежит `owner.email`, а `PropertyDetails` — клиентский компонент: всё, что ему
 * передано, уезжает в поток RSC и видно в исходнике страницы любому без входа.
 * На 24.12.2026 почта стояла у 81 объявления из 81, то есть у всех
 * арендодателей до единого, и выгружалась одним запросом.
 *
 * Показывается она при этом НИГДЕ: ни на сайте, ни в приложении на странице
 * объявления есть только имя и телефон (`property-details.tsx`,
 * `Birklik-mobile/src/app/property/[id].tsx`). Нужна она одному экрану —
 * модераторскому, и он теперь берёт её из `users/{uid}`, куда имеет право.
 * Пункт 21 аудита 2026-12-24.
 *
 * ⚠️ Снимается ЗДЕСЬ, на чтении, а не только в редакторах. Писать перестали, но
 * в базе лежит 81 документ с почтой, и до разового прохода по ним (скрипт
 * `scripts/strip-owner-email.cjs`) утечку закрывает только это место. Убрать
 * снятие после прохода — значит открыть её заново.
 *
 * ⚠️ Имя и телефон остаются намеренно: по ним с арендодателем и связываются,
 * ровно для этого они в публичном документе и лежат — так же написано и в
 * правилах `users/{userId}`.
 */
function withoutOwnerEmail<T extends {owner?: Property['owner']}>(property: T): T {
  if (!property.owner || !('email' in property.owner)) return property
  const {email: _email, ...owner} = property.owner
  return {...property, owner: owner as Property['owner']}
}

/**
 * Занятые даты объявления — ровно то, что нужно календарю, и ничего сверх.
 *
 * ⚠️⚠️ **Почему это НЕ `Booking`.** Страница объявления публичная, а
 * `PropertyDetails` — клиентский компонент. Всё, что ему передано, уезжает в
 * поток RSC и в разметку страницы, то есть видно любому без входа, прямо в
 * исходнике. Раньше сюда отдавались брони ЦЕЛИКОМ: `userName`, `userEmail`,
 * `userPhone`, `userId`, `totalPrice`, причина отказа — по комплекту на каждую.
 * На 24.12.2026 это были контакты 10 гостей из 10, то есть всех, кто когда-либо
 * бронировал.
 *
 * Календарю из брони нужны четыре поля, и это проверено по его коду:
 * `status`, `checkInDate`, `checkOutDate` (закрашивание даты) и `createdAt`
 * (выбрать самую свежую для подписи «последнее бронирование»).
 *
 * Ровно та же ошибка уже чинилась для контактов ВЛАДЕЛЬЦА в списках — см.
 * `toListItem` в `src/lib/property-list.ts`. Вывод применили к владельцам и не
 * применили к гостям.
 *
 * ⚠️ Сами ДАТЫ остаются открытыми намеренно, это решение владельца: человек
 * должен видеть занятость до того, как заведёт учётную запись. Закрываются
 * только контакты, а не факт занятости.
 */
export interface OccupiedRange {
  status: Booking['status']
  checkInDate: string
  checkOutDate: string
  createdAt: string
}

/** Статусы, которые занимают даты. Та же пара, что в `booking-calendar.tsx`. */
const BLOCKING_STATUSES: ReadonlyArray<Booking['status']> = ['approved', 'pending']

export async function getPropertyBookingsForAvailability(
  propertyId: string
): Promise<OccupiedRange[]> {
  // `select` просит у Firestore только нужные поля — лишнее не поедет даже до
  // воркера. Идентификатор приходит всегда, перечислять его не нужно.
  const bookings = await queryDocs<{
    status?: Booking['status']
    checkInDate?: string
    checkOutDate?: string
    createdAt?: string
  }>('bookings', {
    where: [['propertyId', '==', propertyId]],
    select: ['status', 'checkInDate', 'checkOutDate', 'createdAt']
  })

  return bookings
    // Отменённые и отклонённые дат не занимают — их календарь всё равно
    // отбрасывает. Отсеиваем здесь, чтобы в браузер не ехало лишнее.
    .filter(booking => BLOCKING_STATUSES.includes(booking.status as Booking['status']))
    .map(booking => ({
      status: booking.status as Booking['status'],
      checkInDate: booking.checkInDate ?? '',
      checkOutDate: booking.checkOutDate ?? '',
      createdAt: booking.createdAt ?? ''
    }))
}

export async function getSimilarProperties(property: Property): Promise<Property[]> {
  const where: QueryOptions['where'] = [['status', '==', 'active']]
  where.push(property.city ? ['city', '==', property.city] : ['type', '==', property.type])

  // Берём на одно больше десяти: текущий объект может оказаться в выборке и
  // будет отфильтрован.
  const properties = await queryDocs<Omit<Property, 'id'>>('properties', {where, limit: 11})
  return properties
    .filter(isOnDisplay)
    .map(normalizePropertyImageUrls)
    .map(toListItem)
    .filter(p => p.id !== property.id)
    .slice(0, 10)
}

export async function hasUserBookedProperty(userId: string, propertyId: string): Promise<boolean> {
  const bookings = await queryDocs('bookings', {
    where: [
      ['userId', '==', userId],
      ['propertyId', '==', propertyId],
      ['status', '==', 'approved']
    ],
    limit: 1
  })
  return bookings.length > 0
}

export async function getUserRatingForProperty(propertyId: string, userId: string): Promise<number | null> {
  const property = await getDoc<{ratings?: Record<string, number>}>('properties', propertyId)
  if (!property) return null
  const ratings = property.ratings || {}
  return typeof ratings[userId] === 'number' ? ratings[userId] : null
}

export interface CurrentUserProfile {
  id: string
  name: string
  email: string
  phone: string
  avatar?: string
}

export async function getUserProfile(userId: string): Promise<CurrentUserProfile | null> {
  const user = await getDoc<{name?: string; email?: string; phone?: string; avatar?: string}>('users', userId)
  if (!user) return null
  return {id: userId, name: user.name || 'User', email: user.email || '', phone: user.phone || '', avatar: toImageApiUrl(user.avatar)}
}

// Не блокирует рендер страницы; потерянный инкремент при гонке — приемлемая
// плата за счётчик просмотров.
//
// after() обязателен: на Cloudflare Workers промис, который никто не дождался,
// отменяется сразу после отправки ответа, и запись просто не доходила до
// Firestore. after() отдаёт работу в waitUntil воркера — она доделывается
// после рендера, не задерживая ответ.
export function recordPropertyView(propertyId: string): void {
  after(async () => {
    await updateDoc('properties', propertyId, {views: increment(1)}).catch(() => {})
  })
}
