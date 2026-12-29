import {beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
  runTransaction: vi.fn(),
  generateDocumentId: vi.fn(() => 'new-booking-id'),
  getProperty: vi.fn(),
  getUserProfile: vi.fn()
}))

vi.mock('@/lib/firebase/firestore-rest', () => ({
  runTransaction: mocks.runTransaction,
  generateDocumentId: mocks.generateDocumentId,
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  queryDocs: vi.fn()
}))
vi.mock('../queries', () => ({
  getProperty: mocks.getProperty,
  getUserProfile: mocks.getUserProfile
}))
vi.mock('next/cache', () => ({revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn}))

const {createBooking} = await import('./booking')

/**
 * Создание брони.
 *
 * ⚠️ Проверяется то, чего в приложении НЕ БЫЛО ВОВСЕ: срок, прошедшие даты,
 * статус объявления, пересчёт цены и предел ожидающих заявок. Пока бронь
 * писалась прямо в Firestore с телефона, ни одна из этих проверок не
 * выполнялась — правила сверяют только наличие ключей.
 */
describe('createBooking', () => {
  const ACTOR = {uid: 'guest-uid', email: 'guest@example.com'}
  const TOMORROW = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
  const LATER = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)

  const property = (overrides: Record<string, unknown> = {}) => ({
    id: 'property-1',
    ownerId: 'owner-uid',
    status: 'active',
    price: {daily: 100, weekly: 600, monthly: 2400, currency: 'AZN'},
    ...overrides
  })

  /** Транзакция без столкновений: запрос возвращает заданные брони. */
  const withExisting = (existing: unknown[]) => {
    mocks.runTransaction.mockImplementation(async (handler: any) => {
      const written: Record<string, unknown> = {}
      return handler({
        query: async () => existing,
        set: (_collection: string, id: string, data: Record<string, unknown>) => {
          Object.assign(written, {id, ...data})
        }
      }).then((result: unknown) => result)
    })
  }

  beforeEach(() => {
    mocks.runTransaction.mockReset()
    mocks.getProperty.mockResolvedValue(property())
    mocks.getUserProfile.mockResolvedValue({name: 'Гость', phone: '+994500000000'})
    withExisting([])
  })

  it('считает цену и ночи САМ, по документу объявления', async () => {
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)

    expect(result.success).toBe(true)
    if (!result.success) return
    // Три ночи по сто — и ни одно из этих чисел не пришло от клиента.
    expect(result.booking.nights).toBe(3)
    expect(result.booking.totalPrice).toBe(300)
    // Контакты гостя сервер берёт из токена и профиля, а не из запроса.
    expect(result.booking.userEmail).toBe('guest@example.com')
    expect(result.booking.userPhone).toBe('+994500000000')
    expect(result.booking.status).toBe('pending')
  })

  it('отказывает в прошедших датах', async () => {
    const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
    const result = await createBooking(ACTOR, 'property-1', yesterday, LATER)
    expect(result).toEqual({success: false, error: 'past-dates'})
  })

  it('отказывает в сроке длиннее 90 ночей', async () => {
    const farAway = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10)
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, farAway)
    expect(result).toEqual({success: false, error: 'too-many-nights'})
  })

  it('закрывает нападение из аудита: календарь на семьдесят три года', async () => {
    // Та самая заявка, которой можно было закрыть объявление до конца века.
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, '2099-12-31')
    expect(result).toEqual({success: false, error: 'too-many-nights'})
  })

  it('не бронирует то, чего нет на витрине', async () => {
    for (const status of ['draft', 'pending', 'inactive']) {
      mocks.getProperty.mockResolvedValue(property({status}))
      const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
      expect(result).toEqual({success: false, error: 'not-on-display'})
    }
  })

  it('отказывает при пересечении дат', async () => {
    withExisting([
      {userId: 'other', status: 'approved', checkInDate: TOMORROW, checkOutDate: LATER}
    ])
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
    expect(result).toEqual({success: false, error: 'booking-conflict'})
  })

  it('ОЖИДАЮЩАЯ чужая заявка тоже занимает даты', async () => {
    withExisting([
      {userId: 'other', status: 'pending', checkInDate: TOMORROW, checkOutDate: LATER}
    ])
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
    expect(result).toEqual({success: false, error: 'booking-conflict'})
  })

  /**
   * Заявки, заведомо НЕ пересекающиеся с проверяемой.
   *
   * ⚠️ Годы далёкие намеренно. Сначала здесь стояло `2027-0X`, и 28.12.2026
   * проверка «чужие заявки в личный предел не считаются» упала: `LATER` —
   * это «сегодня плюс пять дней», и с наступлением 28-го числа оно доехало до
   * 2027-01-02, то есть заехало внутрь первой из чужих заявок. Проверка ждала
   * согласия, а получила `booking-conflict`. Отказ был верный — негодной была
   * сама проверка: она зависела от того, какой сегодня день.
   */
  const farRanges = (length: number, owner: (index: number) => string) =>
    Array.from({length}, (_, i) => ({
      userId: owner(i),
      status: 'pending',
      checkInDate: `204${i}-06-01`,
      checkOutDate: `204${i}-06-05`
    }))

  it('отказывает после трёх своих ожидающих заявок', async () => {
    // Даты не пересекаются — отказ именно по числу заявок.
    withExisting(farRanges(3, () => ACTOR.uid))
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
    expect(result).toEqual({success: false, error: 'too-many-pending'})
  })

  it('чужие ожидающие заявки в личный предел не считаются', async () => {
    withExisting(farRanges(5, i => `other-${i}`))
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
    expect(result.success).toBe(true)
  })

  it('отказывает по несуществующему объявлению', async () => {
    mocks.getProperty.mockResolvedValue(null)
    const result = await createBooking(ACTOR, 'property-1', TOMORROW, LATER)
    expect(result).toEqual({success: false, error: 'property-not-found'})
  })

  it('отказывает на негодных датах', async () => {
    const result = await createBooking(ACTOR, 'property-1', 'не дата', LATER)
    expect(result).toEqual({success: false, error: 'invalid-input'})
  })
})
