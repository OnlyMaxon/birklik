import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
  type RulesTestContext
} from '@firebase/rules-unit-testing'
import {readFileSync} from 'node:fs'
import path from 'node:path'

// Идентификатор с приставкой demo- гарантирует, что SDK не пойдёт в настоящий
// Firebase даже при неверно выставленных переменных окружения.
const PROJECT_ID = 'demo-birklik-rules'

export const OWNER = 'owner-uid'
export const GUEST = 'guest-uid'
export const STRANGER = 'stranger-uid'
export const MODERATOR = 'moderator-uid'

let testEnv: RulesTestEnvironment | undefined

export async function getTestEnv(): Promise<RulesTestEnvironment> {
  if (testEnv) return testEnv
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080
    }
  })
  return testEnv
}

/**
 * Обычный вошедший человек.
 *
 * ⚠️ `email_verified: true` здесь ОБЯЗАТЕЛЕН, и это не украшение. Правила с
 * 2026-12-22 требуют подтверждённую почту при создании брони и объявления, а
 * `authenticatedContext(uid)` без заявок строит токен, в котором ключа
 * `email_verified` НЕТ ВОВСЕ. Правило проверяет его наличие отдельно (иначе
 * обращение к отсутствующему ключу роняет проверку), то есть такой токен
 * считается неподтверждённым — и пять тестов на создание отвалились сразу же,
 * ещё до выкладки. Боевой токен входа по паролю заявку несёт всегда, поэтому
 * «обычный человек» в тестах обязан выглядеть так же.
 */
export function authed(env: RulesTestEnvironment, uid: string): RulesTestContext {
  return env.authenticatedContext(uid, {email_verified: true})
}

/**
 * Вошёл, но почту НЕ подтвердил.
 *
 * Отдельным помощником, а не `authenticatedContext(uid)` без заявок: так в
 * тесте видно, что проверяется именно неподтверждённая почта, а не случайно
 * обеднённый токен.
 */
export function unverified(env: RulesTestEnvironment, uid: string): RulesTestContext {
  return env.authenticatedContext(uid, {email_verified: false})
}

/**
 * Модератор отличается заявкой в токене, а не документом в базе.
 *
 * Почта подтверждена — у настоящего модератора иначе и не бывает, а без заявки
 * он не смог бы создать ни объявление, ни бронь.
 */
export function moderator(env: RulesTestEnvironment): RulesTestContext {
  return env.authenticatedContext(MODERATOR, {moderator: true, email_verified: true})
}

export function anon(env: RulesTestEnvironment): RulesTestContext {
  return env.unauthenticatedContext()
}

/**
 * Заблокированный модератором — так же заявкой в токене, как и модератор.
 *
 * ⚠️ Именно заявкой, а не полем в документе: правила спрашивают
 * `request.auth.token.blocked`, и тест, подкладывающий поле в `users`, прошёл бы
 * мимо настоящего запрета и ничего бы не проверил.
 */
export function blocked(env: RulesTestEnvironment, uid: string): RulesTestContext {
  // ⚠️ `email_verified: true` здесь тоже обязателен, и по той же причине, по
  // которой заявка `blocked` стоит в токене, а не в документе: без него
  // заблокированному отказывала бы ПРОВЕРКА ПОЧТЫ, а тест на блокировку прошёл
  // бы зелёным, ничего не проверив.
  return env.authenticatedContext(uid, {blocked: true, email_verified: true})
}

export const PROPERTY_ID = 'prop-1'

export function propertyDoc(overrides: Record<string, unknown> = {}) {
  return {
    ownerId: OWNER,
    title: 'Test',
    status: 'active',
    listingTier: 'standard',
    isFeatured: false,
    favorites: [],
    views: 0,
    ...overrides
  }
}

export function bookingDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    propertyId: PROPERTY_ID,
    userId: GUEST,
    ownerId: OWNER,
    userName: 'Guest',
    userEmail: 'guest@example.com',
    userPhone: '+994500000000',
    checkInDate: '2026-10-01',
    checkOutDate: '2026-10-05',
    nights: 4,
    totalPrice: 400,
    createdAt: '2026-09-01T00:00:00.000Z',
    status: 'pending',
    ...overrides
  }
}
