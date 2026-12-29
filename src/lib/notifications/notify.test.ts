import {beforeEach, describe, expect, it, vi} from 'vitest'

const restMocks = vi.hoisted(() => ({getDocMock: vi.fn(), addDocMock: vi.fn()}))

vi.mock('@/lib/firebase/firestore-rest', () => ({
  getDoc: restMocks.getDocMock,
  addDoc: restMocks.addDocMock
}))

const {notify} = await import('./notify')

/**
 * Кто кого вправе уведомлять.
 *
 * ⚠️ Смысл проверки — не текст, а **право**. Раньше писать в чужую ленту мог
 * любой вошедший, и `title` с `message` приходили произвольной строкой: в
 * настоящую ленту, с настоящим значком, ложилось «ваш аккаунт заблокирован,
 * подтвердите данные по ссылке». Пункт 22 аудита 2026-12-24.
 *
 * Правилам Firestore этот вопрос не задать: чтобы сверить, кто в брони
 * владелец, а кто гость, надо саму бронь прочитать.
 */

const OWNER = 'owner-uid'
const GUEST = 'guest-uid'
const STRANGER = 'stranger-uid'

const booking = {
  id: 'booking-1',
  propertyId: 'property-1',
  ownerId: OWNER,
  userId: GUEST,
  userName: 'Гость Гостевой',
  userEmail: 'guest@example.com',
  checkInDate: '2027-01-10',
  checkOutDate: '2027-01-13'
}

const property = {
  id: 'property-1',
  ownerId: OWNER,
  title: {az: 'Mənzil', en: 'Flat', ru: 'Квартира'},
  owner: {name: 'Владелец Владелецов', phone: '+994550000000'}
}

/** Отдаёт документы по коллекции, как это делает `getDoc` в бою. */
function serve(docs: {bookings?: unknown; properties?: unknown}) {
  restMocks.getDocMock.mockImplementation(async (collection: string) => {
    if (collection === 'bookings') return docs.bookings ?? null
    if (collection === 'properties') return docs.properties ?? null
    return null
  })
}

/** Куда и что легло последним вызовом записи. */
function written(): {path: string; data: Record<string, unknown>} {
  const call = restMocks.addDocMock.mock.calls.at(-1)
  return {path: call?.[0] as string, data: call?.[1] as Record<string, unknown>}
}

describe('notify: право уведомлять', () => {
  beforeEach(() => {
    restMocks.getDocMock.mockReset()
    restMocks.addDocMock.mockReset()
    restMocks.addDocMock.mockResolvedValue('notification-1')
  })

  it('владелец уведомляет своего гостя об одобрении', async () => {
    serve({bookings: booking, properties: property})

    const result = await notify({uid: OWNER}, {
      type: 'bookingApproved',
      bookingId: 'booking-1',
      language: 'ru'
    })

    expect(result).toEqual({success: true})
    expect(written().path).toBe(`users/${GUEST}/notifications`)
  })

  it('ЗАПРЕЩЕНО постороннему уведомлять чужого гостя', async () => {
    serve({bookings: booking, properties: property})

    const result = await notify({uid: STRANGER}, {
      type: 'bookingApproved',
      bookingId: 'booking-1',
      language: 'ru'
    })

    expect(result).toEqual({success: false, error: 'not-entitled'})
    expect(restMocks.addDocMock).not.toHaveBeenCalled()
  })

  it('ЗАПРЕЩЕНО гостю выдавать себя за владельца', async () => {
    // Гость вправе послать ОДИН вид — запрос отмены. Одобрение брони от его
    // имени означало бы, что он сам себе её и одобрил.
    serve({bookings: booking, properties: property})

    const result = await notify({uid: GUEST}, {
      type: 'bookingApproved',
      bookingId: 'booking-1',
      language: 'ru'
    })

    expect(result).toEqual({success: false, error: 'not-entitled'})
  })

  it('гость просит владельца об отмене — обратное направление', async () => {
    serve({bookings: booking, properties: property})

    const result = await notify({uid: GUEST}, {
      type: 'cancellationRequest',
      bookingId: 'booking-1',
      language: 'ru'
    })

    expect(result).toEqual({success: true})
    expect(written().path).toBe(`users/${OWNER}/notifications`)
  })

  it('ЗАПРЕЩЕНО владельцу слать запрос отмены за гостя', async () => {
    serve({bookings: booking, properties: property})

    const result = await notify({uid: OWNER}, {
      type: 'cancellationRequest',
      bookingId: 'booking-1',
      language: 'ru'
    })

    expect(result).toEqual({success: false, error: 'not-entitled'})
  })

  it('модератор вправе и то и другое — он разбирает чужие брони', async () => {
    serve({bookings: booking, properties: property})

    expect(await notify({uid: STRANGER, moderator: true}, {
      type: 'bookingRejected',
      bookingId: 'booking-1',
      language: 'ru'
    })).toEqual({success: true})
  })

  it('ЗАПРЕЩЕНО отклонять объявление не модератору', async () => {
    serve({properties: property})

    const result = await notify({uid: OWNER}, {
      type: 'listingRejected',
      propertyId: 'property-1',
      language: 'ru',
      rejectionReason: 'Снимки не те'
    })

    expect(result).toEqual({success: false, error: 'not-entitled'})
    expect(restMocks.addDocMock).not.toHaveBeenCalled()
  })

  it('модератор отклоняет объявление владельцу', async () => {
    serve({properties: property})

    const result = await notify({uid: STRANGER, moderator: true}, {
      type: 'listingRejected',
      propertyId: 'property-1',
      language: 'ru',
      rejectionReason: 'Снимки не те'
    })

    expect(result).toEqual({success: true})
    expect(written().path).toBe(`users/${OWNER}/notifications`)
  })
})

describe('notify: содержимое', () => {
  beforeEach(() => {
    restMocks.getDocMock.mockReset()
    restMocks.addDocMock.mockReset()
    restMocks.addDocMock.mockResolvedValue('notification-1')
    serve({bookings: booking, properties: property})
  })

  it('текст собирается здесь, а не приходит снаружи', async () => {
    await notify({uid: OWNER}, {type: 'bookingApproved', bookingId: 'booking-1', language: 'ru'})

    const {data} = written()
    expect(data.title).toBe('✅ Ваше бронирование принято!')
    expect(data.message).toBe('Ваше бронирование одобрено владельцем')
  })

  it('неизвестный язык откатывается на азербайджанский, а не падает', async () => {
    await notify({uid: OWNER}, {
      type: 'bookingApproved',
      bookingId: 'booking-1',
      // @ts-expect-error — ровно то, что может прийти из тела запроса
      language: 'xx'
    })

    expect(written().data.title).toBe('✅ Müraciətiniz qəbul edildi!')
  })

  it('ставит read: false сам', async () => {
    // Уведомление, рождённое прочитанным, не всплывёт ни значком, ни
    // счётчиком — то есть молча пропадёт. Раньше этого требовали правила от
    // клиента, и требование было верным.
    await notify({uid: OWNER}, {type: 'bookingApproved', bookingId: 'booking-1', language: 'ru'})

    expect(written().data.read).toBe(false)
    expect(written().data.userId).toBe(GUEST)
  })

  it('имя и почту просящего берёт из брони, а не из запроса', async () => {
    await notify({uid: GUEST}, {type: 'cancellationRequest', bookingId: 'booking-1', language: 'ru'})

    expect(written().data.requesterName).toBe('Гость Гостевой')
    expect(written().data.requesterEmail).toBe('guest@example.com')
  })

  it('обрезает причину отказа длиной', async () => {
    await notify({uid: OWNER}, {
      type: 'bookingRejected',
      bookingId: 'booking-1',
      language: 'ru',
      rejectionReason: 'я'.repeat(900)
    })

    expect((written().data.rejectionReason as string).length).toBe(500)
  })

  it('отказывает, когда брони нет', async () => {
    serve({})

    expect(await notify({uid: OWNER}, {
      type: 'bookingApproved',
      bookingId: 'нет-такой',
      language: 'ru'
    })).toEqual({success: false, error: 'booking-not-found'})
  })

  it('отказывает модератору без причины отклонения', async () => {
    // Отклонение без причины бесполезно: владелец не узнает, что исправлять.
    serve({properties: property})

    expect(await notify({uid: STRANGER, moderator: true}, {
      type: 'listingRejected',
      propertyId: 'property-1',
      language: 'ru',
      rejectionReason: '   '
    })).toEqual({success: false, error: 'invalid-input'})
  })
})
