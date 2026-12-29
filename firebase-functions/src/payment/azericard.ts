import * as functions from 'firebase-functions/v1';
import {admin} from '../firebase-admin';
import {applyPaidTier, revokePaidTier} from './apply-tier';
import {
  applyBoostPackage,
  isBoostPackage,
  revokeBoostPackage,
  type BoostPackage,
} from '../boost/apply-boost';
import {BOOST_PRICES, TIER_PRICES} from './prices';
import {claimStateFor, grantAlreadyHappened} from './claim-state';
// ⚠️ Из `generated`: файлы там порождаются из `core/src` на каждой сборке
// (`scripts/sync-core.mjs`) и разойтись с подлинником не могут. Пункт 32.
import {isTierActive} from '../generated/utils/premium-helper';
// ⚠️ Подпись вынесена в общий модуль 27.12.2026: проверять её надо В ДВУХ
// ветках колбэка — на успешном платеже и на возврате, — а пока она жила
// внутри одной, во второй её просто не было. Разбор — в шапке модуля.
import {buildMacSource, callbackSignatureValid, signWithPrivateKey} from '../utils/azericard-signature';
import {ownedImagePath} from '../utils/storage-paths';
import * as crypto from 'crypto';

const AZERICARD_URL_TEST = 'https://testmpi.3dsecure.az/cgi-bin/cgi_link';
const AZERICARD_URL_PROD = 'https://mpi.3dsecure.az/cgi-bin/cgi_link';

const MERCH_NAME = 'Birklik.az';
const MERCH_URL = 'https://birklik.az';
const MERCH_EMAIL = 'info@birklik.az';
const COUNTRY = 'AZ';
const MERCH_GMT = '+4';
const CURRENCY = 'AZN';



function generateTimestamp(): string {
  const now = new Date();
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function generateNonce(): string {
  return crypto.randomBytes(8).toString('hex');
}

function generateOrderId(): string {
  // Cryptographically random 8-digit numeric ID — no timestamp cycle collisions
  return (crypto.randomBytes(4).readUInt32BE(0) % 100000000).toString().padStart(8, '0');
}

async function deleteDraftWithImages(propertyId: string): Promise<void> {
  try {
    const propDoc = await admin.firestore().collection('properties').doc(propertyId).get();
    if (!propDoc.exists) return;

    // Удаляется ТОЛЬКО черновик — объявление, которое до оплаты не существовало
    // как публикация. Всё остальное при неудачной оплате трогать нельзя: оно
    // живёт само по себе, а оплата лишь меняла тариф.
    //
    // Прежде вызов был обвязан условием `!payment.isUpgrade`, а `isUpgrade`
    // считался как «status === 'active'» ещё на этапе initiatePayment. Пока
    // истечение тарифов не работало, скрытых объявлений просто не бывало и это
    // сходило с рук. С появлением расписания expirePaidTiers статус `inactive`
    // стал обычным делом — и неудачная попытка продлить такое объявление снесла
    // бы его вместе с фотографиями.
    const status = propDoc.data()?.status;
    if (status !== 'draft') {
      console.warn(`[Azericard] Skip delete of ${propertyId}: status is '${status}', not a draft`);
      return;
    }

    const images: string[] = propDoc.data()?.images || [];
    // Хозяин берётся из ДОКУМЕНТА, а не из адреса: адрес во власти того, кто
    // подавал объявление, и ему доверять нельзя — см. шапку `ownedImagePath`.
    const ownerId = String(propDoc.data()?.ownerId ?? '');
    await propDoc.ref.delete();
    const bucket = admin.storage().bucket();
    for (const url of images) {
      // ⚠️ Прежде здесь стояло `url.match(/\/o\/(.+?)\?/)` без всякой проверки
      // пути. Удаление идёт под сервис-аккаунтом, которому в хранилище можно
      // всё, а список снимков пишет сам человек — то есть, вписав в свой
      // черновик чужие адреса и отменив оплату, можно было стереть чужие
      // фотографии навсегда. Аудит 2026-12-24, пункт 2.
      const decision = ownedImagePath(url, ownerId);
      if (decision.kind === 'unparsed') {
        console.warn(`[Azericard] Снимок ${propertyId}: адрес не разобрался, файл остался:`, url);
        continue;
      }
      if (decision.kind === 'foreign') {
        console.warn(
          `[Azericard] Снимок ${propertyId} лежит в ЧУЖОЙ папке — не трогаю: ` +
          `${decision.path} (папка ${decision.folder || '—'}, владелец ${ownerId || '—'})`
        );
        continue;
      }
      try {
        await bucket.file(decision.path).delete();
      } catch { /* файл уже удалён */ }
    }
  } catch (error) {
    console.error('[Azericard] Failed to delete draft property:', propertyId, error);
  }
}

/**
 * Действует ли у объявления платный тариф прямо сейчас.
 *
 * ⚠️ Правило берётся из `generated`, а не переписывается здесь. Раньше это была
 * копия `isTierActive` — пункт 32 аудита 2026-12-24. Приведение типа стоит в
 * одном месте: из базы поля приходят как `unknown`, а правилу нужен свой вид.
 */
function hasActivePaidTier(data: Record<string, unknown>): boolean {
  const tier = data.listingTier;
  if (tier !== 'vip' && tier !== 'premium') return false;
  return isTierActive(
    {
      listingTier: tier,
      premiumExpiresAt: data.premiumExpiresAt as string | undefined,
      vipExpiresAt: data.vipExpiresAt as string | undefined
    },
    tier
  );
}

// =========================================================
// FUNCTION 1: initiatePayment
// Вызывается с фронтенда после валидации формы.
// Создаёт запись о платеже и возвращает параметры для
// редиректа на страницу оплаты Azericard.
// =========================================================
export const initiatePayment = functions
  .region('europe-west1')
  .runWith({ secrets: ['AZERICARD_PRIVATE_KEY', 'AZERICARD_TERMINAL', 'AZERICARD_CALLBACK_URL', 'AZERICARD_ENV'] })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
    }

    const { propertyId, tier, duration, kind, boostCount } = data as {
      propertyId: string;
      tier?: 'vip' | 'premium';
      duration?: '14days' | '30days';
      /**
       * Что покупают. Отсутствие означает тариф: так зовёт эта функция с 2025
       * года, и открытая в браузере страница может быть старее сегодняшней
       * выкладки.
       */
      kind?: 'tier' | 'boost';
      boostCount?: number;
    };

    const isBoost = kind === 'boost';

    if (!propertyId) {
      throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
    }
    if (!isBoost && (!tier || !duration)) {
      throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
    }

    // Проверяем что объявление принадлежит пользователю
    const propertySnap = await admin.firestore().collection('properties').doc(propertyId).get();
    if (!propertySnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Property not found');
    }
    if (propertySnap.data()!.ownerId !== context.auth.uid) {
      throw new functions.https.HttpsError('permission-denied', 'Not your property');
    }

    let amount: number | undefined;

    if (isBoost) {
      if (!isBoostPackage(boostCount)) {
        throw new functions.https.HttpsError('invalid-argument', 'Invalid boost package');
      }

      // ⚠️ Здесь единственное место, где подъём можно ОТКАЗАТЬ, не теряя чужих
      // денег. После оплаты `applyBoostPackage` применяет что заплатили и
      // отказывать уже не вправе.
      //
      // Поднимать можно только то, что стоит на витрине: у черновика, ждущего
      // модерации и скрытого объявления подъём сгорел бы впустую — его сутки
      // истекли бы раньше, чем объявление кого-то увидит.
      const target = propertySnap.data() ?? {};
      if (target.status !== 'active') {
        throw new functions.https.HttpsError('failed-precondition', 'Listing is not on display');
      }
      if (hasActivePaidTier(target)) {
        // VIP и Premium и так стоят выше всех обычных. Подъём внутри своей
        // полосы код поддерживает, но продавать его платному тарифу мы не
        // договаривались — кнопки у него нет, значит и платежа быть не должно.
        throw new functions.https.HttpsError('failed-precondition', 'Paid tier ranks above standard already');
      }

      amount = BOOST_PRICES[boostCount];
    } else {
      amount = TIER_PRICES[tier!]?.[duration!];
    }

    if (!amount) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid tier or duration');
    }

    const privateKey = process.env.AZERICARD_PRIVATE_KEY?.trim();
    const terminal = process.env.AZERICARD_TERMINAL?.trim();
    const callbackUrl = process.env.AZERICARD_CALLBACK_URL?.trim();

    if (!privateKey || !terminal || !callbackUrl) {
      throw new functions.https.HttpsError('internal', 'Payment not configured');
    }

    const orderId = generateOrderId();
    const timestamp = generateTimestamp();
    const nonce = generateNonce();
    const tierLabel = tier === 'premium' ? 'Premium' : 'VIP';
    const daysLabel = duration === '14days' ? '14 gun' : '30 gun';
    // Описание видно человеку в выписке по карте, поэтому пишется латиницей без
    // диакритики: банк не обещает в этом поле ничего, кроме ASCII.
    const description = isBoost
      ? `Birklik.az Boost - ${boostCount} defe`
      : `Birklik.az ${tierLabel} - ${daysLabel}`;

    const params: Record<string, string> = {
      AMOUNT: amount.toFixed(2),
      CURRENCY,
      ORDER: orderId,
      DESC: description,
      TERMINAL: terminal,
      MERCH_NAME,
      MERCH_URL,
      EMAIL: MERCH_EMAIL,
      TRTYPE: '1',
      COUNTRY,
      MERCH_GMT,
      TIMESTAMP: timestamp,
      NONCE: nonce,
      BACKREF: callbackUrl,
      LANG: 'AZ',
    };

    // MAC fields per official Azericard auth-fin-RSA.php example
    const macFields = ['AMOUNT', 'CURRENCY', 'TERMINAL', 'TRTYPE', 'TIMESTAMP', 'NONCE', 'MERCH_URL'];
    const macSource = buildMacSource(macFields, params);
    params.P_SIGN = signWithPrivateKey(macSource, privateKey);

    const isUpgrade = propertySnap.data()?.status === 'active';

    // Сохраняем запись о платеже
    await admin.firestore().collection('payments').add({
      propertyId,
      userId: context.auth.uid,
      // Касса. У записей банка этого поля долго не было — он был единственной
      // кассой, и подписывать было нечего. Счётчик выручки такие записи
      // по-прежнему понимает (без поля касса считается банковской), но новые
      // пишем явно: разбирать журнал по умолчанию — дурная привычка.
      provider: 'azericard',
      // Что именно куплено. У подъёма тарифа нет, у тарифа нет числа подъёмов —
      // по этому полю колбэк и решает, какую из двух функций применять.
      kind: isBoost ? 'boost' : 'tier',
      ...(isBoost ? { boostCount } : { tier, duration }),
      amount,
      orderId,
      // ⚠️ Поле пишется, но РЕШЕНИЙ ПО НЕМУ БОЛЬШЕ НЕ ПРИНИМАЕТСЯ НИГДЕ —
      // проверено по всем трём хранилищам 29.12.2026. Остаётся как след того,
      // что считалось верным в миг перехода в банк: по нему видно, продлением
      // объявление считали или первой оплатой.
      //
      // ⚠️ Опираться на него нельзя, и это выстрадано. Он вычисляется ДО
      // перехода в банк как «status === 'active'», а пока человек платит,
      // статус может смениться: ночная функция `expirePaidTiers` переводит
      // истёкшее в `inactive`. Поэтому и чистка черновика, и выбор статуса
      // после оплаты смотрят на НЫНЕШНИЙ статус документа — см.
      // `deleteDraftWithImages` выше и `apply-tier.ts`. Пункт 43 аудита.
      //
      // У подъёма всегда `true`: поднимают существующее объявление.
      isUpgrade: isBoost ? true : isUpgrade,
      status: 'awaiting_payment',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const isTest = process.env.AZERICARD_ENV !== 'production';
    return {
      paymentUrl: isTest ? AZERICARD_URL_TEST : AZERICARD_URL_PROD,
      params,
    };
  });

// =========================================================
// FUNCTION 2: azericardCallback
// Azericard после платежа POST-ит результат сюда через браузер.
// Проверяем подпись, обновляем объявление и редиректим пользователя.
// =========================================================
export const azericardCallback = functions
  .region('europe-west1')
  .runWith({ secrets: ['AZERICARD_PUBLIC_KEY'] })
  .https.onRequest(async (req, res) => {
    const frontendBase = 'https://birklik.az';

    // Azericard redirects via GET on user cancel — clean up draft and bail
    if (req.method !== 'POST') {
      const cancelOrder = (req.query.ORDER ?? req.query.order) as string | undefined;
      if (cancelOrder) {
        const snap = await admin.firestore()
          .collection('payments')
          .where('orderId', '==', cancelOrder)
          .where('status', '==', 'awaiting_payment')
          .limit(1)
          .get();
        if (!snap.empty) {
          const doc = snap.docs[0];
          const payment = doc.data();
          // ⚠️ Условия `!payment.isUpgrade` здесь БОЛЬШЕ НЕТ, и это не упущение.
          // Настоящая защита живёт внутри `deleteDraftWithImages`: она удаляет
          // только документ со статусом `draft`, а всё остальное пропускает с
          // записью в журнал. Условие снаружи осталось от прежнего устройства и
          // читалось так, будто проверка живёт здесь, — а `isUpgrade` считался
          // ещё при создании платежа и для скрытого объявления был ложным.
          // Пункт 43 аудита 2026-12-24.
          await deleteDraftWithImages(payment.propertyId);
          await doc.ref.update({ status: 'cancelled', cancelledAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        res.redirect(`${frontendBase}/dashboard?payment=failed`);
      } else {
        res.redirect(`${frontendBase}/dashboard`);
      }
      return;
    }

    // Ключ читается ЗДЕСЬ, до разбора тела: подпись нужна обеим веткам — и
    // успешному платежу, и возврату. Раньше он читался ниже ветки возврата, и
    // это было частью той же беды: проверить подпись в возврате было нечем.
    const azericardPublicKey = process.env.AZERICARD_PUBLIC_KEY;

    const body = req.body as Record<string, string>;
    const { ORDER, ACTION, RC, APPROVAL, RRN, INT_REF, AMOUNT, TERMINAL, TRTYPE, P_SIGN } = body;

    if (!ORDER) {
      res.redirect(`${frontendBase}/dashboard?payment=error`);
      return;
    }

    // Возврат денег (TRTYPE=22).
    //
    // ⚠️ До 2026-10-15 эта ветка только метила платёж `reversed` и объявления НЕ
    // ТРОГАЛА — то есть человек возвращал себе деньги и оставлял себе тариф. Это
    // было известно и записано ещё 2026-08-09, когда удаляли `performReversal`:
    // «успешный возврат не понижал тариф объявления». Функцию убрали, а дыру
    // оставили. Теперь оплаченное забирается.
    //
    // ⚠️ Возврат, сделанный из кабинета банка, сюда скорее всего не приходит
    // вовсе — колбэк привязан к нашему `BACKREF`. Поэтому эта ветка не
    // единственная защита: ручной возврат придётся сопровождать ручным
    // понижением. Разбор показывает такие платежи — `pnpm payments:stuck`.
    if (TRTYPE === '22') {
      if (ACTION === '0' && RC === '00') {
        // ⚠️⚠️ **ПОДПИСЬ ПРОВЕРЯЕТСЯ И ЗДЕСЬ.** До 27.12.2026 не проверялась
        // вовсе: ветка возврата снимала тариф и подъём и выходила через
        // `return` ДО проверки, которая стояла ниже с пометкой «только для
        // успешных транзакций».
        //
        // Чего это стоило. Адрес колбэка публичный и входа не требует, а
        // `initiatePayment` возвращает номер заказа прямо в браузер покупателю.
        // То есть запрос `TRTYPE=22 ACTION=0 RC=00 ORDER=<номер>` снимал у
        // человека оплаченное — безвозвратно и без всякой проверки, кто его
        // прислал. Удерживала только неизвестность восьмизначного номера, а это
        // не защита.
        //
        // ⚠️ Поля подписи взяты ТЕ ЖЕ, что у успешного платежа: какими полями
        // банк подписывает именно возврат, нами не выяснено. Если он подпишет
        // иначе, настоящий возврат сюда не пройдёт — и это выбрано сознательно.
        // Отказать настоящему возврату значит оставить человеку тариф, который
        // он вернул: беда видимая, поправимая вручную и записанная в платёж
        // ниже. Принять поддельный — значит отнять оплаченное у постороннего,
        // и поправить это нечем.
        const callbackParams = {
          AMOUNT,
          TERMINAL,
          APPROVAL: APPROVAL ?? '',
          RRN: RRN ?? '',
          INT_REF: INT_REF ?? '',
        };

        if (!azericardPublicKey) {
          console.error('[Azericard] ВОЗВРАТ без ключа проверки — не принимаю. ORDER:', ORDER);
          res.redirect(`${frontendBase}/dashboard?payment=error`);
          return;
        }

        if (!callbackSignatureValid(callbackParams, P_SIGN, azericardPublicKey)) {
          console.error(
            '[Azericard] ВОЗВРАТ С НЕГОДНОЙ ПОДПИСЬЮ — оплаченное НЕ снято. ORDER:', ORDER
          );
          // Метим сам платёж, чтобы разбор увидел: либо это чьё-то нападение,
          // либо банк подписывает возврат другими полями и починка нужна здесь.
          // Молча отказать нельзя — настоящий возврат так и потерялся бы.
          const suspect = await admin.firestore()
            .collection('payments')
            .where('orderId', '==', ORDER)
            .limit(1)
            .get();
          if (!suspect.empty) {
            await suspect.docs[0].ref.update({
              reversalUnverified: true,
              reversalUnverifiedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
          }
          res.redirect(`${frontendBase}/dashboard?payment=error`);
          return;
        }

        const reversalQuery = await admin.firestore()
          .collection('payments')
          .where('orderId', '==', ORDER)
          .where('status', '==', 'completed')
          .limit(1)
          .get();
        if (!reversalQuery.empty) {
          const doc = reversalQuery.docs[0];
          const reversed = doc.data();

          // Сначала забираем оплаченное, потом метим платёж. Обратный порядок
          // оставил бы «возвращено» на объявлении с живым тарифом, если отзыв
          // сорвётся, — а это ровно та дыра, которую закрываем.
          let revoked: string;
          if (reversed.kind === 'boost') {
            const taken = await revokeBoostPackage({
              propertyId: reversed.propertyId,
              reason: `возврат по заказу ${ORDER}`,
            });
            revoked = `подъём снят, отобрано ${taken}`;
          } else {
            const ok = await revokePaidTier({
              propertyId: reversed.propertyId,
              reason: `возврат по заказу ${ORDER}`,
            });
            revoked = ok ? 'тариф снят' : 'объявления уже нет';
          }

          await doc.ref.update({
            status: 'reversed',
            reversedAt: admin.firestore.FieldValue.serverTimestamp(),
            revokeResult: revoked,
          });
          console.log('[Azericard] Reversal success. ORDER:', ORDER, '—', revoked);
        } else {
          // Платежа в `completed` нет: либо возврат пришёл дважды, либо по
          // заказу, который мы не проводили. Второе — повод смотреть глазами.
          console.warn('[Azericard] Reversal: нет завершённого платежа по заказу', ORDER);
        }
        res.redirect(`${frontendBase}/dashboard?payment=reversed`);
      } else {
        console.warn('[Azericard] Reversal failed. ORDER:', ORDER, 'ACTION:', ACTION, 'RC:', RC);
        res.redirect(`${frontendBase}/dashboard?payment=reversal_failed`);
      }
      return;
    }

    // Верификация подписи Azericard (MPI public key) на успешном платеже.
    //
    // ⚠️ Возврат (TRTYPE=22) проверяется ОТДЕЛЬНО и ВЫШЕ: он уходит из функции
    // своим `return` и сюда не доходит. Прежняя пометка «только для успешных
    // транзакций» описывала не замысел, а дыру — см. разбор в той ветке.
    if (ACTION === '0' && RC === '00') {
      // Нечем проверить подпись — значит платёж не принимается.
      //
      // Прежнее условие включало проверку только при наличии ключа: пустой или
      // потерянный секрет молча превращал колбэк в «принимаю что угодно». Цена
      // такой оплошности высокая — свой ORDER пользователь знает, initiatePayment
      // возвращает его прямо в браузер, а адрес колбэка публичный.
      if (!azericardPublicKey) {
        console.error('[Azericard] AZERICARD_PUBLIC_KEY не задан — платёж не принимается. ORDER:', ORDER);
        res.redirect(`${frontendBase}/dashboard?payment=error`);
        return;
      }

      const cbParams = { AMOUNT, TERMINAL, APPROVAL: APPROVAL ?? '', RRN: RRN ?? '', INT_REF: INT_REF ?? '' };

      // ⚠️ Здесь стояли восемь записей `[DEBUG]` — исходник MAC, начало и длина
      // подписи, строки ключа — и писались они при КАЖДОЙ успешной оплате.
      // Временная отладка от 15.10.2026; убраны 27.12.2026 (аудит, пункт 44).
      // Понадобится снова — включать на время разбора, а не держать в бою.
      if (!callbackSignatureValid(cbParams, P_SIGN, azericardPublicKey)) {
        console.error('[Azericard] Invalid P_SIGN on success for ORDER:', ORDER);
        res.redirect(`${frontendBase}/dashboard?payment=error`);
        return;
      }
    }

    // ⚠️⚠️ **ЗАХВАТ ПЛАТЕЖА. Выдавать оплаченное вправе ровно один вызов.**
    //
    // Прежде здесь стоял запрос `orderId == … and status == 'awaiting_payment'`,
    // а статус менялся на `completed` уже ПОСЛЕ выдачи. Это ЧТЕНИЕ, а не
    // захват: два одновременных POST — повтор браузера, двойная отправка формы,
    // повторная доставка от банка — оба находили запись в ожидании и оба
    // доходили до выдачи. Для подъёма это удвоенный пакет за одну оплату, для
    // тарифа — как лягут чтения.
    //
    // У магазинов такой щели нет: там номер покупки захватывается через
    // `claimRef.create()`, который падает на занятом документе
    // (`verify-play-purchase.ts`, `verify-apple-purchase.ts`). Здесь ключ —
    // сама запись платежа, поэтому захват делается транзакцией: прочитать
    // состояние и перевести в `processing` одним неделимым действием.
    // Аудит 2026-12-24, пункт 9.
    //
    // ⚠️ Отбор по статусу УБРАН из запроса намеренно: нам нужно отличать «такого
    // заказа нет» от «его уже взяли в работу». С фильтром оба случая выглядели
    // одинаково — «записи нет».
    const byOrder = await admin.firestore()
      .collection('payments')
      .where('orderId', '==', ORDER)
      .limit(1)
      .get();

    if (byOrder.empty) {
      console.error('[Azericard] Payment record not found for ORDER:', ORDER);
      res.redirect(`${frontendBase}/dashboard?payment=error`);
      return;
    }

    const paymentDoc = byOrder.docs[0];

    /**
     * Что делать с этим платежом.
     *
     * `claimed` — захватили мы, выдаём.
     * `resume`  — захватил прошлый вызов и умер, не дойдя до конца. Доводим:
     *             невыданное отнимает у человека деньги, а повторная выдача в
     *             худшем случае прибавит лишний день. Ошибаемся в сторону
     *             покупателя — тот же выбор, что у магазинов.
     * `already` — уже выдано, отвечаем успехом и ничего не трогаем.
     * `stale`   — платёж в состоянии, из которого выдавать нечего (отменён,
     *             протух, возвращён). Прежний фильтр по статусу вёл себя так же.
     */
    const claim = await admin.firestore().runTransaction(async (tx) => {
      const snap = await tx.get(paymentDoc.ref);
      const data = snap.data() ?? {};
      const state = claimStateFor(data.status);

      if (state === 'claimed') {
        tx.update(paymentDoc.ref, {
          status: 'processing',
          claimedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      return {state, data};
    });

    if (claim.state === 'already') {
      console.log('[Azericard] Повторный колбэк по уже выданному заказу:', ORDER);
      res.redirect(`${frontendBase}/dashboard?payment=success`);
      return;
    }

    if (claim.state === 'stale') {
      console.error(
        '[Azericard] Колбэк по платежу в негодном состоянии. ORDER:', ORDER,
        'статус:', claim.data.status
      );
      res.redirect(`${frontendBase}/dashboard?payment=error`);
      return;
    }

    if (claim.state === 'resume') {
      // Захват был, выдача могла и состояться — признак тот же, что у магазинов:
      // СЛЕД выдачи, а не сама отметка. Есть след — значит упало уже после, и
      // остаётся только дописать статус.
      if (grantAlreadyHappened(claim.data)) {
        await paymentDoc.ref.update({
          status: 'completed',
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        console.warn('[Azericard] Выдача была, статус дописан задним числом. ORDER:', ORDER);
        res.redirect(`${frontendBase}/dashboard?payment=success`);
        return;
      }
      console.error(
        '[Azericard] Платёж захвачен, но оплаченное НЕ выдано — довожу до конца. ORDER:', ORDER
      );
    }

    const payment = claim.data;

    /** Деньги взяты, а выдать оказалось нечему. Ставится ниже, читается разбором. */
    let needsRefund = false;

    // Сверка суммы из колбэка с той, что мы сами посчитали при создании платежа.
    // Подпись банка покрывает поле AMOUNT, подделать его нельзя — но подпись
    // доказывает лишь «банк это подписал», а не «банк провёл столько, сколько мы
    // просили».
    //
    // ⚠️⚠️ **Отказываем ТОЛЬКО при недоплате, и это главное решение здесь.**
    // Первая версия проверки (2026-10-15, до вечера того же дня) отказывала на
    // любом расхождении — и это было опасно ровно тем, от чего мы весь день
    // лечились. Формат поля AMOUNT у банка нами НЕ ПРОВЕРЕН живьём: если он
    // когда-нибудь пришлёт копейки целым числом («5500» вместо «55.00») или
    // сменит разделитель, строгая проверка начала бы отвергать **каждую
    // правильную оплату**. Деньги списаны, тариф не поставлен, и так по всем
    // платежам подряд — хуже прежней дыры.
    //
    // Поэтому направления разведены:
    //   заплатили МЕНЬШЕ  → отказ: это и есть злоупотребление, за которое
    //                       выдавался бы тариф за пятьдесят пять по оплате в один
    //   заплатили БОЛЬШЕ  → применяем и ГРОМКО пишем в журнал: так выглядел бы
    //                       сменившийся формат, и платить за это покупателю не
    //                       должен никто
    //
    // Нечисловая сумма (другой разделитель) даёт NaN и проверку не включает —
    // тоже намеренно: «не смог разобрать» не повод отказывать оплате.
    const expectedAmount = Number(payment.amount);
    const paidAmount = Number(AMOUNT);
    const amountKnown =
      ACTION === '0' && RC === '00' &&
      Number.isFinite(expectedAmount) && Number.isFinite(paidAmount);

    if (amountKnown && paidAmount < expectedAmount - 0.01) {
      console.error(
        '[Azericard] НЕДОПЛАТА. ORDER:', ORDER,
        'ждали:', expectedAmount, 'в колбэке:', paidAmount
      );
      await paymentDoc.ref.update({
        status: 'amount_mismatch',
        paidAmount,
        // Деньги у человека всё-таки взяли, пусть и не столько. Разбор должен
        // это показать — решает человек, вернуть или доплатить.
        needsRefund: true,
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      res.redirect(`${frontendBase}/dashboard?payment=error`);
      return;
    }

    if (amountKnown && paidAmount > expectedAmount + 0.01) {
      console.error(
        '[Azericard] СУММА БОЛЬШЕ ОЖИДАЕМОЙ — применяем, но это надо разобрать. ORDER:',
        ORDER, 'ждали:', expectedAmount, 'в колбэке:', paidAmount
      );
      await paymentDoc.ref.update({amountMismatch: paidAmount});
    }

    // Тип операции только записываем в журнал, но НЕ отказываем по нему.
    // Запрос мы отправляем с TRTYPE=1, и всё остальное на успешном пути
    // неожиданно; но отказать живой оплате из-за незнакомого кода хуже, чем
    // применить её и увидеть странность в журнале.
    if (ACTION === '0' && RC === '00' && TRTYPE && TRTYPE !== '1') {
      console.warn('[Azericard] Неожиданный TRTYPE на успехе. ORDER:', ORDER, 'TRTYPE:', TRTYPE);
    }

    // ACTION=0 и RC=00 означает успешный платёж
    if (ACTION === '0' && RC === '00') {
      // Что применять, решает запись о платеже, а не параметры колбэка: банк
      // присылает только номер заказа и подпись, и ничего не знает про тарифы.
      if (payment.kind === 'boost') {
        // Число подъёмов перепроверяется, хотя писали его мы сами: запись могли
        // поправить руками в консоли, а по ней начисляется оплаченное.
        if (!isBoostPackage(payment.boostCount)) {
          console.error('[Azericard] Битое число подъёмов в платеже:', ORDER, payment.boostCount);
          res.redirect(`${frontendBase}/dashboard?payment=error`);
          return;
        }
        const {boostedAt, remaining} = await applyBoostPackage({
          propertyId: payment.propertyId,
          count: payment.boostCount as BoostPackage,
          ownerId: payment.userId,
          source: 'azericard',
        });
        // ⚠️ СЛЕД ВЫДАЧИ пишется СРАЗУ, отдельной записью, а не вместе с
        // итоговым статусом ниже. По нему доведение отличает «захватили и
        // умерли до выдачи» от «выдали и умерли после». Умри функция между
        // выдачей и итоговой записью — без следа повтор начислил бы пакет
        // второй раз. Так же устроены магазины: `claimRef.update({applied:
        // true, boostedAt})` сразу после начисления.
        await paymentDoc.ref.update({boostedAt, remaining});
      } else {
        // Тариф, срок и статус ставит общая функция: ровно то же делает покупка
        // через Google Play. Подпись банка проверена выше — это единственное, что
        // отличает два пути.
        const {applied, expiryDate} = await applyPaidTier({
          propertyId: payment.propertyId,
          tier: payment.tier,
          duration: payment.duration,
        });

        // След выдачи — сразу, по той же причине, что у подъёма выше.
        if (applied) await paymentDoc.ref.update({expiryDate});

        // ⚠️ Объявление исчезло между оплатой и колбэком. Деньги уже списаны,
        // отказывать поздно, бросать нельзя (платёж остался бы в
        // `awaiting_payment` навсегда). Платёж помечаем так, чтобы разбор его
        // нашёл: это кандидат на возврат, и решает человек.
        if (!applied) {
          needsRefund = true;
        }
      }

      await paymentDoc.ref.update({
        status: 'completed',
        approval: APPROVAL ?? '',
        rrn: RRN ?? '',
        intRef: INT_REF ?? '',
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(needsRefund ? {applied: false, needsRefund: true} : {}),
      });

      // Подъём возвращаем на страницу объявления: там человек и нажимал кнопку,
      // и там же видно, что объявление поднято и сколько подъёмов осталось.
      // Тариф по-прежнему ведёт в кабинет — после оплаты черновика объявление
      // уходит на модерацию, и показывать его страницу рано.
      res.redirect(
        payment.kind === 'boost'
          ? `${frontendBase}/property/${payment.propertyId}?payment=success`
          : `${frontendBase}/dashboard?payment=success`
      );
    } else {
      console.warn('[Azericard] Payment failed. ORDER:', ORDER, 'ACTION:', ACTION, 'RC:', RC);

      await paymentDoc.ref.update({
        status: 'failed',
        rc: RC ?? '',
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // Защита — внутри `deleteDraftWithImages`, см. разбор выше по файлу.
      await deleteDraftWithImages(payment.propertyId);

      res.redirect(`${frontendBase}/dashboard?payment=failed`);
    }
  });


// FUNCTION 3 (performReversal, TRTYPE=22) удалена 2026-08-09.
// Пользовательского интерфейса у неё не было ни в одной ветке: админ-панель
// возврата убрали коммитом 8fabb3d, а функция осталась задеплоенной и вызываемой
// напрямую любым залогиненным пользователем. Проверки владельца в ней не было
// с самого начала (08c367b), и успешный возврат не понижал тариф объявления —
// то есть позволял вернуть деньги, сохранив premium.
// Возвраты делаются вручную через кабинет Azericard. Понадобится снова —
// восстанавливать сразу с проверкой isModerator() и понижением тарифа.
