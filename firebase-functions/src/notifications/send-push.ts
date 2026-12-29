import {admin} from '../firebase-admin'

interface PushPayload {
  type: string
  title: string
  message: string
  propertyId?: string
  bookingId?: string
  /**
   * Канал уведомлений на Android: он решает ЗВУК.
   *
   * ⚠️ Начиная с Android 8 поле `sound` в сообщении не действует вовсе — звук
   * берётся из канала, а каналы создаются на устройстве в `MainApplication.kt`
   * приложения. Идентификаторы обязаны совпадать с теми, что там; разойдутся —
   * FCM нарисует уведомление в своём резервном канале, то есть со системным
   * звуком и без всплытия, и никакой ошибки при этом не будет.
   *
   * Пусто означает «не знаем, к чему это относится» — тогда и остаётся
   * резервный канал, как было до 2026-11-22 у всех уведомлений подряд.
   */
  channel?: 'booking' | 'moderation'
}

/**
 * Sends an FCM push notification to all registered devices of a user.
 * Automatically removes invalid/expired tokens from Firestore.
 */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<void> {
  try {
    const userSnap = await admin.firestore().doc(`users/${userId}`).get()
    if (!userSnap.exists) return

    const fcmTokens: string[] = userSnap.data()?.fcmTokens || []
    if (fcmTokens.length === 0) return

    const invalidTokens: string[] = []

    await Promise.all(
      fcmTokens.map(async (token) => {
        try {
          await admin.messaging().send({
            token,
            // data-only push — sw.js handles showing the notification
            //
            // ⚠️ Только на вебе. На Android блок `webpush` игнорируется, а
            // data-only сообщение при закрытом приложении НЕ показывает ничего:
            // оно молча уходит в фоновый обработчик. Поэтому ниже добавлен блок
            // `android.notification` — с ним уведомление рисует сама система.
            // Нужны оба: приёмники у веба и у приложения разные.
            data: {
              type: payload.type,
              title: payload.title,
              body: payload.message,
              propertyId: payload.propertyId || '',
              bookingId: payload.bookingId || '',
            },
            // Приложение на Expo (репозиторий Birklik-mobile). Токены попадают
            // в то же поле users.fcmTokens — см. registerPushToken там.
            //
            // Канал указывается — ниже, из `payload.channel`. Каналы заводит
            // само приложение в `MainApplication.kt`; подробности и цена
            // несовпадения имён — в шапке поля `channel` этого файла.
            //
            // ⚠️ Раньше здесь стояло «канал не указан намеренно, нужен notifee
            // и пересборка». Это перестало быть правдой 2026-11-22, когда
            // каналы завели, а комментарий остался. Пункт 37 аудита
            // 2026-12-24: в этом файле на пояснения полагаются сильнее
            // обычного — слишком многое нельзя проверить иначе как ухом.
            //
            // ⚠️ При ОТКРЫТОМ приложении это уведомление не показывается
            // вообще. Сообщение с блоком `notification` Android отдаёт в
            // `onMessage`, а такого обработчика в приложении НЕТ — не «система
            // прячет намеренно», а показывать некому. Починка требует новой
            // сборки и на 2026-12-27 владельцем не заказана.
            android: {
              priority: 'high',
              notification: {
                title: payload.title,
                body: payload.message,
                // ⚠️ `defaultSound` остаётся для Android 7 и младше: там каналов
                // нет и звук задаёт само уведомление. На 8 и старше его молча
                // перебивает канал — и это не недоработка, а устройство системы.
                defaultSound: true,
                priority: 'high',
                ...(payload.channel ? { channelId: payload.channel } : {}),
              },
            },
            // ⚠️ Блок для iPhone. Без него на айфон НЕ ПРИХОДИЛО НИЧЕГО, и это
            // проверено владельцем живьём 2026-11-22: на андроид уведомление о
            // брони пришло, на айфон — нет.
            //
            // Причина не в доставке, а в виде посылки. У FCM сообщение считается
            // показываемым, если в нём есть либо верхний блок `notification`,
            // либо `apns.payload.aps.alert`. Здесь не было ни того, ни другого —
            // только `data`, `android` и `webpush`, — то есть для iOS это была
            // посылка «только данные». Такие iOS не показывает вовсе: ни баннера,
            // ни звука. А показать их самому приложению нечем: обработчика
            // входящих сообщений в нём нет, только регистрация токена
            // (`push-service.ts`), и система там единственный рисовальщик.
            //
            // Android этого не замечал, потому что ему отвечает блок выше, а веб
            // рисует уведомление сам в `public/sw.js`. Поэтому поломка и жила:
            // две платформы из трёх работали.
            //
            // ⚠️ `content-available` здесь НЕ ставится намеренно. Он поднимает
            // приложение в фоне, а поднимать его незачем: обработчика всё равно
            // нет, а лишнее пробуждение тратит батарею и на части устройств
            // задерживает саму доставку.
            //
            // ⚠️ Числа на значке приложения тоже нет намеренно: непрочитанные мы
            // на сервере не считаем, а поставить неверное число хуже, чем не
            // ставить никакого — уйдёт и не сбросится.
            apns: {
              headers: {
                // 10 — «показать немедленно». Для тихих посылок APNs требует 5,
                // но наша именно показываемая.
                'apns-priority': '10',
                'apns-push-type': 'alert',
              },
              payload: {
                aps: {
                  alert: {
                    title: payload.title,
                    body: payload.message,
                  },
                  // Свой звук на iOS — имя файла, который лежит ВНУТРИ сборки
                  // приложения. Сервер может только назвать его: папки `ios/` в
                  // репозитории приложения нет, её создаёт prebuild на стороне
                  // EAS, и файл туда кладёт плагин
                  // `plugins/with-ios-notification-sounds.js` — он же следит,
                  // чтобы файл попал в фазу Copy Bundle Resources.
                  //
                  // ⚠️ Имя обязано совпадать с именем файла в сборке, как
                  // `channelId` обязан совпадать с каналом Android. Разойдутся —
                  // ошибки не будет: по документации Apple при ненайденном файле
                  // играет системный звук, то есть поломка слышна только ухом.
                  //
                  // ⚠️ Отсюда же следует, что у кого стоит сборка БЕЗ этих файлов
                  // (1.0.15 и младше, то есть всё, что вышло до декабря 2026),
                  // звук останется системным. Это осознанная цена: иначе своего
                  // звука не получил бы никто и никогда.
                  //
                  // Без канала — `default`, ровно как на Android уведомление без
                  // `channelId` остаётся на резервном канале: своих звуков для
                  // остальных типов никто не выбирал.
                  sound: payload.channel ? `${payload.channel}.wav` : 'default',
                  // Прорывается через «Не беспокоить» и держится на экране час.
                  // Это НЕ «критическое» уведомление: разрешения у Apple просить
                  // не надо, достаточно права
                  // `com.apple.developer.usernotifications.time-sensitive`,
                  // объявленного в `app.json` приложения.
                  //
                  // ⚠️ Пока сборка iOS не вышла, права в приложении нет, и iOS
                  // это поле просто игнорирует — вреда ноль, поэтому ставим
                  // заранее и не правим посылку второй раз.
                  'interruption-level': 'time-sensitive',
                },
              },
            },
            webpush: {
              headers: { Urgency: 'high' },
              notification: {
                title: payload.title,
                body: payload.message,
                icon: 'https://birklik.az/brand/generated/logo-192x192.png',
                badge: 'https://birklik.az/brand/generated/logo-96x96.png',
                tag: payload.type,
                renotify: true,
              },
              data: {
                type: payload.type,
                propertyId: payload.propertyId || '',
                bookingId: payload.bookingId || '',
              },
            },
          })
        } catch (err: any) {
          // ⚠️ Список намеренно короткий. Оба кода говорят ровно об одном:
          // устройства с этим токеном больше нет — приложение снесли, данные
          // очистили, токен сменился. Такой токен можно убирать смело.
          //
          // ⚠️ `messaging/invalid-argument` здесь НЕ ЛЕЖИТ, и это главное в
          // этом месте. FCM возвращает его и про саму ПОСЫЛКУ: негодный
          // `channelId`, слишком большой груз, неверное поле в `apns`. А
          // посылка у всех одна — значит ошибка в её сборке стёрла бы токены
          // СРАЗУ ВСЕМ, кому она уходила, и пуши вернулись бы только после
          // того, как каждый заново откроет приложение. В журнале при этом
          // стояло бы бодрое «Removed N invalid token(s)», то есть поломка
          // выглядела бы как уборка. Пункт 15 аудита 2026-12-24.
          //
          // Риск не выдуманный: `channelId`, имя звукового файла и блок `apns`
          // добавлены в ноябре–декабре 2026, и выше в этом же файле записано,
          // что при несовпадении имён ошибки не будет вовсе.
          const deadTokenCodes = [
            'messaging/invalid-registration-token',
            'messaging/registration-token-not-registered',
          ]
          if (deadTokenCodes.includes(err.code)) {
            invalidTokens.push(token)
          } else {
            // Всё прочее — беда посылки, а не токена: называем код и оставляем
            // токен на месте.
            console.error(`[FCM] Send failed for token ${token.slice(0, 10)}...:`, err.code)
          }
        }
      })
    )

    // Clean up stale tokens
    if (invalidTokens.length > 0) {
      await admin.firestore().doc(`users/${userId}`).update({
        fcmTokens: admin.firestore.FieldValue.arrayRemove(...invalidTokens),
      })
      console.log(`[FCM] Removed ${invalidTokens.length} invalid token(s) for user ${userId}`)
    }
  } catch (err) {
    console.error('[FCM] sendPushToUser failed:', err)
  }
}
