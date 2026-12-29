import {afterAll, beforeEach, describe, it} from 'vitest'
import {assertFails, assertSucceeds} from '@firebase/rules-unit-testing'
import {collection, deleteDoc, doc, getDocs, query, setDoc, updateDoc, where} from 'firebase/firestore'
import {getTestEnv, authed, moderator, OWNER, GUEST, STRANGER, PROPERTY_ID} from './helpers'

// ⚠️ КОЛЛЕКЦИЯ УПРАЗДНЕНА (пункт 23 аудита 2026-12-24): писать сюда перестали
// обе площадки, состояние отмены живёт в самой брони. Чтение и удаление
// оставлены НАМЕРЕННО — приложение 1.0.15–1.0.17 ищет здесь при удалении, и в
// его `deleteProperty` этот поиск стоит ПЕРЕД удалением самих броней. Запрети
// чтение — запрос упал бы, catch проглотил бы отказ, и брони остались бы
// неудалёнными. Поэтому проверки чтения ниже сохранены как есть: они стерегут
// именно уборку у старых сборок.
//
// Проверяется боевой путь удаления брони. Сама бронь модератору была разрешена
// всегда, но deleteBooking сначала подчищает связанные запросы отмены — и вот
// этот поиск ему запрещали. Исключение обрывало всю функцию, в браузере
// появлялось permission-denied, бронь оставалась на месте.
//
// ⚠️ Firestore проверяет правила по УСЛОВИЯМ запроса, а не по найденным
// документам. Поэтому здесь именно запросы к коллекции, а не чтение документа
// по идентификатору: только так видно, что владельцу мало искать по одному
// bookingId — правило смотрит в ownerId, значит и запрос обязан.

const env = await getTestEnv()
const BOOKING_ID = 'booking-1'

function requestDoc(overrides: Record<string, unknown> = {}) {
  return {
    bookingId: BOOKING_ID,
    propertyId: PROPERTY_ID,
    ownerId: OWNER,
    guestId: GUEST,
    guestName: 'Guest',
    guestEmail: 'guest@example.com',
    checkInDate: '2026-10-01',
    checkOutDate: '2026-10-05',
    status: 'pending',
    ...overrides
  }
}

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'cancellationRequests', 'req-1'), requestDoc())
  })
})

afterAll(async () => {
  await env.cleanup()
})

const requests = (ctx: {firestore: () => any}) => collection(ctx.firestore(), 'cancellationRequests')

describe('cancellationRequests: поиск при удалении брони', () => {
  // Ровно то, что делает cleanupCancellationRequests для модератора: ветка
  // правила не касается полей документа, поэтому одного bookingId достаточно.
  it('модератор ищет по одному bookingId', async () => {
    await assertSucceeds(
      getDocs(query(requests(moderator(env)), where('bookingId', '==', BOOKING_ID)))
    )
  })

  it('владелец ищет по bookingId вместе с ownerId', async () => {
    await assertSucceeds(
      getDocs(query(
        requests(authed(env, OWNER)),
        where('bookingId', '==', BOOKING_ID),
        where('ownerId', '==', OWNER)
      ))
    )
  })

  // Так ищет deleteProperty, когда объявление удаляет ВЛАДЕЛЕЦ: одна выборка по
  // себе на всё объявление вместо запроса на каждую бронь. Ограничение по
  // ownerId совпадает с веткой правила, поэтому bookingId здесь не нужен.
  it('владелец ищет по одному ownerId — так удаляет своё объявление', async () => {
    await assertSucceeds(
      getDocs(query(requests(authed(env, OWNER)), where('ownerId', '==', OWNER)))
    )
  })

  it('гость ищет по bookingId вместе с guestId', async () => {
    await assertSucceeds(
      getDocs(query(
        requests(authed(env, GUEST)),
        where('bookingId', '==', BOOKING_ID),
        where('guestId', '==', GUEST)
      ))
    )
  })

  // Это и есть прежнее поведение кода: ограничения по владельцу нет, и запрос
  // отклоняется целиком — независимо от того, что в нём лежит.
  it('ЗАПРЕЩЕНО владельцу искать по одному bookingId', async () => {
    await assertFails(
      getDocs(query(requests(authed(env, OWNER)), where('bookingId', '==', BOOKING_ID)))
    )
  })

  it('ЗАПРЕЩЕНО постороннему выдавать себя за владельца', async () => {
    await assertFails(
      getDocs(query(
        requests(authed(env, STRANGER)),
        where('bookingId', '==', BOOKING_ID),
        where('ownerId', '==', OWNER)
      ))
    )
  })

  it('ЗАПРЕЩЕНО постороннему читать всю коллекцию', async () => {
    await assertFails(getDocs(requests(authed(env, STRANGER))))
  })
})

describe('cancellationRequests: создавать нельзя никому', () => {
  // Создание было подделываемым: правила требовали только `guestId == uid`, а
  // `bookingId`, `propertyId` и `ownerId` принимали как есть. Теперь дверь
  // закрыта целиком, и проверяется это от лица каждого, у кого раньше было
  // право.
  it('ЗАПРЕЩЕНО гостю завести запрос', async () => {
    await assertFails(
      setDoc(doc(requests(authed(env, GUEST)), 'req-new'), requestDoc())
    )
  })

  it('ЗАПРЕЩЕНО владельцу завести запрос', async () => {
    await assertFails(
      setDoc(doc(requests(authed(env, OWNER)), 'req-new'), requestDoc({guestId: OWNER}))
    )
  })

  it('ЗАПРЕЩЕНО даже модератору', async () => {
    await assertFails(
      setDoc(doc(requests(moderator(env)), 'req-new'), requestDoc())
    )
  })

  it('ЗАПРЕЩЕНО владельцу отвечать на запрос', async () => {
    // Раньше владелец переводил статус в approved/rejected. Отвечать не на что:
    // решение записывается в саму бронь.
    await assertFails(
      updateDoc(doc(requests(authed(env, OWNER)), 'req-1'), {
        status: 'approved',
        respondedAt: '2026-12-27T00:00:00.000Z'
      })
    )
  })
})

describe('cancellationRequests: уборка старых сборок жива', () => {
  // ⚠️ Самое важное в этом файле после упразднения: приложение в магазинах
  // по-прежнему ходит сюда, и ходить ему нужно БЕЗ отказа.
  it('владелец удаляет оставшийся документ', async () => {
    await assertSucceeds(deleteDoc(doc(requests(authed(env, OWNER)), 'req-1')))
  })

  it('гость удаляет оставшийся документ', async () => {
    await assertSucceeds(deleteDoc(doc(requests(authed(env, GUEST)), 'req-1')))
  })

  it('ЗАПРЕЩЕНО постороннему удалять чужой', async () => {
    await assertFails(deleteDoc(doc(requests(authed(env, STRANGER)), 'req-1')))
  })
})
