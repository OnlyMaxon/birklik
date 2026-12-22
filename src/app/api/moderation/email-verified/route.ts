import {getAccessToken, getServiceAccount} from '@/lib/firebase/google-auth'
import {verifyIdToken} from '@/lib/auth/id-token'
import {getSession} from '@/lib/auth/session'

/**
 * Кто из людей подтвердил почту — для раздела «Люди» в модераторке.
 *
 * ## Почему признака НЕТ в базе
 *
 * Напрашивалось завести в профиле поле `emailVerified`. Решено не заводить, и
 * причина решающая: **Firebase Auth знает этот признак у ВСЕХ учётных записей,
 * включая самые первые.** Проверено 2026-12-22 чтением `accounts:batchGet` под
 * сервис-аккаунтом: 296 учёток, подтверждена почта у 199, и записи «не знаю»
 * нет НИ ОДНОЙ. То есть опасение «база уже на триста человек, старых не
 * определить» не подтвердилось — определяются все.
 *
 * Поле в Firestore при этом потребовало бы переноса трёхсот документов, правки
 * правил (клиенту нельзя давать писать себе «подтверждён»), слежения за
 * свежестью в двух приложениях — и всё это ради копии того, что и так
 * известно. Копия же умеет расходиться с оригиналом, а оригинал — нет.
 *
 * ## Почему отдельный адрес, а не чтение из клиента
 *
 * Список учётных записей отдаёт только Identity Toolkit под сервис-аккаунтом.
 * Из браузера и из приложения туда ходить нечем, и правильно, что нечем. Тот же
 * приём, что у `/api/property/*`: клиенту недоступное делает сервер.
 *
 * ## Кто сюда пускается
 *
 * Только модератор, и личность принимается ДВУМЯ способами. Сайт живёт на
 * сессионной куке, приложение шлёт токен входа в заголовке `Authorization` —
 * куки у него нет и быть не может. Разбор различий — в шапке `verifyIdToken`.
 *
 * ⚠️ Право берётся из ЗАЯВКИ (`moderator`), а не из поля `isModerator` в
 * профиле: поле расставляет скрипт, правом оно не является, и по нему сервер
 * только ищет, кому разослать уведомления.
 */

/** Сколько учёток просим за один обход. Предел Identity Toolkit — 1000. */
const PAGE_SIZE = 500

/** Предохранитель от бесконечного обхода, если ответ вдруг зациклится. */
const MAX_PAGES = 20

interface AccountRecord {
  localId?: string
  emailVerified?: boolean
}

async function moderatorFromRequest(request: Request): Promise<boolean> {
  // Сперва кука: на сайте это обычный случай, и лишней проверки подписи токена
  // она не стоит.
  const session = await getSession()
  if (session) return session.moderator

  const actor = await verifyIdToken(request)
  return actor?.moderator === true
}

export async function GET(request: Request): Promise<Response> {
  if (!(await moderatorFromRequest(request))) {
    // 403, а не 401: вход мог состояться, не хватает именно права.
    return Response.json({success: false, error: 'forbidden'}, {status: 403})
  }

  try {
    const {projectId} = getServiceAccount()
    const token = await getAccessToken()

    // uid → подтверждена ли почта. Отдаём ПОЛНУЮ карту, а не список
    // неподтверждённых.
    //
    // ⚠️ Это не щедрость, а необходимость. Пометку интерфейс ставит только
    // неподтверждённым, то есть её отсутствие читается как «подтверждён».
    // Прислав один список, мы не дали бы отличить «про этого известно, что он
    // в порядке» от «про этого не известно ничего» — а таких в базе есть: на
    // 2026-12-22 десять профилей остались от удалённых учёток, записи в Auth у
    // них нет вовсе. По полной карте интерфейс видит их отсутствие и честно
    // помечает.
    const verified: Record<string, boolean> = {}

    let pageToken = ''
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url =
        `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:batchGet` +
        `?maxResults=${PAGE_SIZE}${pageToken ? `&nextPageToken=${encodeURIComponent(pageToken)}` : ''}`

      const response = await fetch(url, {headers: {Authorization: `Bearer ${token}`}})
      if (!response.ok) {
        throw new Error(`accounts:batchGet ${response.status}`)
      }

      const data = (await response.json()) as {users?: AccountRecord[]; nextPageToken?: string}
      for (const account of data.users ?? []) {
        if (account.localId) verified[account.localId] = account.emailVerified === true
      }

      pageToken = data.nextPageToken ?? ''
      if (!pageToken) break
    }

    return Response.json(
      {success: true, verified},
      // ⚠️ `no-store` обязателен: ответ зависит от того, КТО спросил, и
      // попасть в общий кэш он не должен ни на секунду.
      {headers: {'Cache-Control': 'no-store'}}
    )
  } catch (error) {
    console.error('[Moderation] Проверка почты не удалась:', error)
    // ⚠️ Отказ отдаём ЧЕСТНО, а не пустой картой. Пустая карта на стороне
    // интерфейса означала бы «ни про кого ничего не известно» — и это правда,
    // — но соблазн прочитать её как «все подтверждены» слишком велик, а
    // различать эти случаи интерфейс обязан: он показывает про отказ отдельную
    // подпись.
    return Response.json({success: false, error: 'lookup-failed'}, {status: 502})
  }
}
