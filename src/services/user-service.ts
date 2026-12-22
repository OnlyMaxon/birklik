import { collection, getDocs } from 'firebase/firestore'
import { db } from '../lib/firebase/client'
import {toImageApiUrl} from '../lib/images'

export interface UserRecord {
  id: string
  name: string
  email: string
  phone: string
  avatar?: string
  createdAt: string
  /**
   * Блокировка модератором. Пишет эти поля только функция `setUserBlocked` —
   * правила Firestore не дают браузеру трогать их ни у себя, ни у другого.
   */
  blocked?: boolean
  blockedReason?: string
  blockedAt?: string
  blockedBy?: string
}

/**
 * Все пользователи для вкладки «Люди», свежие сверху.
 *
 * Сортировка сделана в памяти намеренно. `orderBy('createdAt')` молча
 * выбрасывает документы, у которых поля нет вовсе, — так один профиль из 134 в
 * боевой базе не показывался на вкладке совсем. Тот же капкан уже обойдён в
 * `getAllBookings`.
 */
export const getAllUsers = async (): Promise<UserRecord[]> => {
  try {
    const snapshot = await getDocs(collection(db, 'users'))
    return snapshot.docs
      .map(doc => {
        const user = { id: doc.id, ...doc.data() } as UserRecord
        return {...user, avatar: toImageApiUrl(user.avatar)}
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  } catch {
    return []
  }
}

/**
 * Кто подтвердил почту: uid → признак, плюс отметка об отказе.
 *
 * ⚠️ Признак НЕ хранится в Firestore намеренно — его знает сама Firebase Auth,
 * у всех учётных записей до единой. Разбор решения — в шапке обработчика
 * `/api/moderation/email-verified`.
 *
 * Отказ возвращается ОТМЕТКОЙ, а не пустой картой, по тому же правилу, что у
 * `getRevenueMonths`: пометку интерфейс ставит только неподтверждённым, значит
 * её отсутствие читается как «подтверждён», и молчаливый отказ показал бы всех
 * подтверждёнными. Это враньё в самую удобную сторону.
 */
export interface EmailVerifiedLookup {
  /** Пусто и `failed: false` бывает только у пустой базы. */
  map: Record<string, boolean>
  failed: boolean
}

export const getEmailVerifiedMap = async (): Promise<EmailVerifiedLookup> => {
  try {
    // Кука уходит сама: адрес свой, и браузер прикладывает её к запросу на тот
    // же домен. Токен в заголовке нужен только приложению.
    const response = await fetch('/api/moderation/email-verified', {cache: 'no-store'})
    if (!response.ok) return {map: {}, failed: true}

    const data = (await response.json()) as {success?: boolean; verified?: Record<string, boolean>}
    if (!data.success || !data.verified) return {map: {}, failed: true}

    return {map: data.verified, failed: false}
  } catch {
    return {map: {}, failed: true}
  }
}
