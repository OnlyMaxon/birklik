import { collection, doc, getDoc, getDocs } from 'firebase/firestore'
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
 * Имя, почта и телефон одного человека — для модератора.
 *
 * ⚠️ Почему понадобилось отдельное чтение. Почта владельца раньше лежала в
 * самом объявлении (`owner.email`), а `properties` читаются ВСЕМИ: почты всех
 * 81 арендодателей выгружались одним запросом без входа. Из документа
 * объявления поле убрано (пункт 21 аудита 2026-12-24), и модераторский экран
 * берёт её оттуда, где ей и место, — из профиля.
 *
 * Права на это у модератора уже были: `users/{userId}` разрешено читать
 * владельцу профиля и модератору (`firestore.rules`). Новых прав не заводилось.
 *
 * ⚠️ Отказ возвращается как `null`, и экран показывает прочерк. Молча подставить
 * пустую строку нельзя: модератор решил бы, что почты у человека нет, тогда как
 * на деле её просто не прочитали.
 */
export const getUserContacts = async (
  userId: string
): Promise<{name: string; email: string; phone: string} | null> => {
  try {
    const snapshot = await getDoc(doc(db, 'users', userId))
    if (!snapshot.exists()) return null
    const data = snapshot.data() as Partial<UserRecord>
    return {
      name: data.name || '',
      email: data.email || '',
      phone: data.phone || ''
    }
  } catch {
    return null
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
