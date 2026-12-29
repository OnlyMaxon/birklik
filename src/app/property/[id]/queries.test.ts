import {beforeEach, describe, expect, it, vi} from 'vitest'

const restMocks = vi.hoisted(() => ({queryDocsMock: vi.fn(), getDocMock: vi.fn()}))

vi.mock('@/lib/firebase/firestore-rest', () => ({
  queryDocs: restMocks.queryDocsMock,
  getDoc: restMocks.getDocMock,
  updateDoc: vi.fn(),
  increment: vi.fn(),
  DOCUMENT_ID: '__name__'
}))

// unstable_cache вне Next мешает: модуль зовёт его на импорте для соседних
// выборок, хотя проверяемая через него не проходит.
vi.mock('next/cache', () => ({unstable_cache: (fn: unknown) => fn}))
vi.mock('next/server', () => ({after: (fn: () => void) => fn()}))

const {getPropertyBookingsForAvailability, getProperty} = await import('./queries')

/**
 * Проверка занятых дат на странице объявления.
 *
 * ⚠️ Смысл проверки — **не даты, а то, чего в ответе быть не должно**. Страница
 * объявления публичная, и всё, что уезжает в клиентский компонент, попадает в
 * её разметку: видно любому без входа. До 27.12.2026 сюда отдавались брони
 * целиком, вместе с именем, почтой и телефоном каждого гостя.
 *
 * Если кто-то однажды вернёт сюда `Booking`, типы промолчат — `OccupiedRange`
 * сузится структурно, а лишние поля просто поедут дальше. Поймать это может
 * только такая проверка.
 */
describe('getPropertyBookingsForAvailability', () => {
  beforeEach(() => {
    restMocks.queryDocsMock.mockReset()
  })

  /** Бронь, как её отдал бы Firestore без отбора полей. */
  const fullBooking = (status: string, checkIn: string, checkOut: string) => ({
    id: `booking-${checkIn}`,
    propertyId: 'property-1',
    status,
    checkInDate: checkIn,
    checkOutDate: checkOut,
    createdAt: `${checkIn}T10:00:00.000Z`,
    // Ровно то, что не должно доехать до браузера:
    userId: 'guest-uid',
    ownerId: 'owner-uid',
    userName: 'Гость Гостевой',
    userEmail: 'guest@example.com',
    userPhone: '+994550000000',
    nights: 3,
    totalPrice: 300,
    rejectionReason: 'причина'
  })

  it('отдаёт ТОЛЬКО четыре поля — без имени, почты и телефона гостя', async () => {
    restMocks.queryDocsMock.mockResolvedValue([fullBooking('approved', '2026-12-25', '2026-12-28')])

    const result = await getPropertyBookingsForAvailability('property-1')

    expect(result).toEqual([
      {
        status: 'approved',
        checkInDate: '2026-12-25',
        checkOutDate: '2026-12-28',
        createdAt: '2026-12-25T10:00:00.000Z'
      }
    ])
    // Отдельным утверждением, чтобы отказ читался сразу: контакты не уехали.
    expect(Object.keys(result[0]).sort()).toEqual(
      ['checkInDate', 'checkOutDate', 'createdAt', 'status']
    )
  })

  it('просит у Firestore только нужные поля', async () => {
    restMocks.queryDocsMock.mockResolvedValue([])

    await getPropertyBookingsForAvailability('property-1')

    expect(restMocks.queryDocsMock).toHaveBeenCalledWith('bookings', {
      where: [['propertyId', '==', 'property-1']],
      select: ['status', 'checkInDate', 'checkOutDate', 'createdAt']
    })
  })

  it('отсеивает отменённые и отклонённые — дат они не занимают', async () => {
    restMocks.queryDocsMock.mockResolvedValue([
      fullBooking('approved', '2026-12-25', '2026-12-28'),
      fullBooking('pending', '2027-01-02', '2027-01-05'),
      fullBooking('cancelled', '2026-12-10', '2026-12-12'),
      fullBooking('rejected', '2026-12-15', '2026-12-17'),
      fullBooking('cancellation_requested', '2026-12-20', '2026-12-22')
    ])

    const result = await getPropertyBookingsForAvailability('property-1')

    // Пара статусов та же, что в `booking-calendar.tsx`: занимают даты только
    // подтверждённая и ожидающая ответа.
    expect(result.map(range => range.status)).toEqual(['approved', 'pending'])
  })

  it('переживает брони без дат, а не падает на них', async () => {
    // В боевой базе встречаются записи с недостающими полями — выборка с
    // `select` вернёт их без ключей вовсе.
    restMocks.queryDocsMock.mockResolvedValue([{status: 'approved'}])

    const result = await getPropertyBookingsForAvailability('property-1')

    expect(result).toEqual([{status: 'approved', checkInDate: '', checkOutDate: '', createdAt: ''}])
  })
})

/**
 * Что уезжает на публичную страницу вместе с самим объявлением.
 *
 * ⚠️ Та же беда, что с бронями, только про ВЛАДЕЛЬЦА: `properties` читаются
 * всеми, а `PropertyDetails` — клиентский компонент, и документ целиком
 * попадает в разметку страницы. Почта стояла у 81 объявления из 81. Пункт 21
 * аудита 2026-12-24.
 */
describe('getProperty', () => {
  beforeEach(() => {
    restMocks.getDocMock.mockReset()
  })

  const propertyWithEmail = () => ({
    title: {az: 'Mənzil', en: 'Mənzil', ru: 'Mənzil'},
    status: 'active',
    images: [],
    owner: {
      name: 'Владелец Владелецов',
      phone: '+994550000000',
      // Ровно то, что не должно доехать до браузера:
      email: 'owner@example.com'
    }
  })

  it('снимает почту владельца, оставляя имя и телефон', async () => {
    restMocks.getDocMock.mockResolvedValue(propertyWithEmail())

    const property = await getProperty('property-1')

    expect(property?.owner).toEqual({
      name: 'Владелец Владелецов',
      phone: '+994550000000'
    })
    // Отдельным утверждением: ключа нет вовсе, а не «пустая строка».
    expect(Object.keys(property!.owner)).not.toContain('email')
  })

  it('не трогает объявление без блока владельца', async () => {
    // В боевой базе такие встречаются — падать на них нельзя.
    restMocks.getDocMock.mockResolvedValue({title: {az: 'A', en: 'A'}, images: []})

    await expect(getProperty('property-1')).resolves.toBeTruthy()
  })

  it('отдаёт null, когда объявления нет', async () => {
    restMocks.getDocMock.mockResolvedValue(null)

    expect(await getProperty('property-1')).toBeNull()
  })
})
