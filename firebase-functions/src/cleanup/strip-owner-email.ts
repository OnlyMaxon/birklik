#!/usr/bin/env ts-node
// firebase-functions/src/cleanup/strip-owner-email.ts
/**
 * Разовый проход: убрать `owner.email` из документов объявлений.
 *
 * ## Зачем
 *
 * `properties` читаются ВСЕМИ — это витрина, так и задумано. Но в документе
 * лежала почта владельца, а страница объявления отдаёт документ в клиентский
 * компонент: всё переданное уезжает в поток RSC и видно в исходнике страницы
 * любому без входа. Замер 24.12.2026: почта стояла у 81 объявления из 81, то
 * есть у всех арендодателей до единого, и выгружалась одним запросом.
 *
 * Показывается она при этом НИГДЕ: ни на сайте, ни в приложении на странице
 * объявления нет ничего, кроме имени и телефона. Нужна она одному экрану —
 * модераторскому, и он теперь берёт её из `users/{uid}`. Пункт 21 аудита
 * 2026-12-24.
 *
 * ## Почему отдельным проходом, а не «оно само»
 *
 * Писать почту перестали оба редактора сайта и приложение, но в базе остаются
 * те самые 81 документ. До прохода утечку закрывает только снятие на чтении
 * (`withoutOwnerEmail` в `src/app/property/[id]/queries.ts`) — то есть сайт.
 * Любой, кто читает Firestore напрямую, почту по-прежнему увидит.
 *
 * ⚠️ Почта НЕ ТЕРЯЕТСЯ: она есть в профиле (`users/{uid}.email`) и в Firebase
 * Auth. Здесь убирается только публичная копия.
 *
 * ## Как запускать
 *
 *   pnpm email:strip              -- только отчёт, ничего не пишет
 *   pnpm email:strip -- --execute -- убрать поле
 *
 * ⚠️ Без `--execute` скрипт НИЧЕГО не меняет. Так устроены и соседние
 * инструменты в этой папке: по умолчанию отчёт.
 */

import {admin} from '../firebase-admin';
import * as path from 'path';

const serviceAccountPath = path.join(__dirname, '../../serviceAccountKey.json');

try {
  admin.initializeApp({
    credential: admin.credential.cert(require(serviceAccountPath)),
  });
} catch (error) {
  console.error('Не удалось инициализировать Firebase Admin:', error);
  process.exit(1);
}

const execute = process.argv.includes('--execute');

/**
 * ⚠️ Пишется ТОЛЬКО ключ `owner.email`, точечно, через точку в пути. Записать
 * `owner` целиком значило бы заменить карту и снести имя с телефоном — ровно
 * тот способ, которым правка с сайта стирала русский текст (пункт 17).
 */
const EMAIL_FIELD = 'owner.email';

async function main(): Promise<void> {
  const db = admin.firestore();
  const snapshot = await db.collection('properties').get();

  const withEmail: {id: string; email: string}[] = [];
  for (const doc of snapshot.docs) {
    const owner = doc.get('owner');
    const email = owner && typeof owner === 'object' ? (owner as Record<string, unknown>).email : undefined;
    if (typeof email === 'string' && email.length > 0) {
      withEmail.push({id: doc.id, email});
    }
  }

  console.log(`Объявлений всего: ${snapshot.size}`);
  console.log(`С почтой в документе: ${withEmail.length}`);

  if (withEmail.length === 0) {
    console.log('Убирать нечего.');
    return;
  }

  if (!execute) {
    // Почта в отчёт НЕ печатается: это ровно то, что мы прячем, а журналы
    // прогона остаются в терминале и в истории команд.
    console.log('Это отчёт. Чтобы убрать поле, запусти с --execute');
    return;
  }

  // Пакетами по 400: предел у Firestore — 500 действий на пакет.
  const BATCH = 400;
  let done = 0;
  for (let from = 0; from < withEmail.length; from += BATCH) {
    const batch = db.batch();
    for (const item of withEmail.slice(from, from + BATCH)) {
      batch.update(db.collection('properties').doc(item.id), {
        [EMAIL_FIELD]: admin.firestore.FieldValue.delete(),
      });
    }
    await batch.commit();
    done += Math.min(BATCH, withEmail.length - from);
    console.log(`Убрано у ${done} из ${withEmail.length}`);
  }

  console.log('Готово. Почта осталась в users/{uid} и в Firebase Auth.');
}

main().catch(error => {
  console.error('Прогон сорвался:', error);
  process.exit(1);
});
