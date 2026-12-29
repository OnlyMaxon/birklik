import {describe, expect, it, vi} from 'vitest'
import type {Comment} from '@birklik/core/types'

vi.mock('@/lib/firebase/firestore-rest', () => ({
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  queryDocs: vi.fn(),
  runTransaction: vi.fn(),
  arrayUnion: vi.fn(),
  generateDocumentId: vi.fn()
}))
// `unstable_cache` нужен не самому модулю, а соседнему `queries.ts`, который
// он тянет за собой: без заглушки падает сам импорт.
vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn
}))
vi.mock('next/server', () => ({after: (fn: () => void) => fn()}))

const {commentCapacityRefusal} = await import('./interactions')

/**
 * Пределы отзывов.
 *
 * ⚠️ Проверяется не «спам», а защита документа: отзывы лежат массивом внутри
 * объявления, у документа Firestore предел 1 МиБ, и переполненный документ
 * перестаёт принимать записи вообще — вплоть до выдачи оплаченного тарифа.
 *
 * Самое лёгкое место ошибиться — ОТВЕТЫ: они вложены в отзыв, но вес растят так
 * же. Забудь их сосчитать, и предел обходится ответами.
 */
describe('commentCapacityRefusal', () => {
  const comment = (userId: string, replies: string[] = []): Comment => ({
    id: `c-${Math.random()}`,
    userId,
    userName: 'кто-то',
    text: 'текст',
    createdAt: '2026-12-27T00:00:00.000Z',
    replies: replies.map(replyUser => ({
      id: `r-${Math.random()}`,
      userId: replyUser,
      userName: 'кто-то',
      text: 'ответ',
      createdAt: '2026-12-27T00:00:00.000Z'
    }))
  })

  it('пропускает, когда отзывов нет вовсе', () => {
    expect(commentCapacityRefusal(undefined, 'me')).toBeNull()
    expect(commentCapacityRefusal([], 'me')).toBeNull()
  })

  it('пропускает обычное объявление с парой отзывов', () => {
    expect(commentCapacityRefusal([comment('a'), comment('b')], 'me')).toBeNull()
  })

  it('отказывает, когда у объявления кончилось место', () => {
    // 200 отзывов от разных людей: предел документа, а не человека.
    const many = Array.from({length: 200}, (_, i) => comment(`user-${i}`))
    expect(commentCapacityRefusal(many, 'me')).toEqual({success: false, error: 'comments-full'})
  })

  it('СЧИТАЕТ ОТВЕТЫ в общем пределе — они в том же массиве', () => {
    // Сто отзывов, у каждого по одному ответу = двести записей. Считай мы
    // только верхний уровень, предел обошёлся бы ответами вдвое.
    const nested = Array.from({length: 100}, (_, i) => comment(`user-${i}`, [`other-${i}`]))
    expect(commentCapacityRefusal(nested, 'me')).toEqual({success: false, error: 'comments-full'})
  })

  it('отказывает одному человеку после пяти его записей', () => {
    const mine = Array.from({length: 5}, () => comment('me'))
    expect(commentCapacityRefusal(mine, 'me')).toEqual({success: false, error: 'comment-limit-user'})
    // А соседу место ещё есть: предел личный, не общий.
    expect(commentCapacityRefusal(mine, 'somebody-else')).toBeNull()
  })

  it('считает свои ОТВЕТЫ в личном пределе тоже', () => {
    // Один отзыв и четыре ответа от того же человека — пятая запись.
    const mixed = [comment('me', ['me', 'me', 'me', 'me'])]
    expect(commentCapacityRefusal(mixed, 'me')).toEqual({success: false, error: 'comment-limit-user'})
  })

  it('не путает чужие ответы со своими', () => {
    const theirs = [comment('other', ['other', 'other', 'other', 'other', 'other'])]
    expect(commentCapacityRefusal(theirs, 'me')).toBeNull()
  })
})
