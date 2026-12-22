import {admin} from '../firebase-admin';

/**
 * Уведомление модераторам о новом зарегистрировавшемся человеке.
 *
 * ## Почему триггер стоит на ДОКУМЕНТЕ ПРОФИЛЯ, а не на учётной записи
 *
 * У Firebase есть готовый `functions.auth.user().onCreate` — он срабатывает в
 * тот миг, когда заведена учётка. Здесь он НЕ ГОДИТСЯ, и причина простая:
 * регистрация идёт двумя шагами. Сперва создаётся учётная запись, и только
 * потом пишется профиль с именем, почтой и телефоном — на сайте это делает
 * серверный экшен `completeRegistrationAction`, в приложении клиент сразу
 * после `createUserWithEmailAndPassword`. Триггер учётки опередил бы вторую
 * половину, и модератор получал бы «зарегистрировался кто-то» без имени.
 *
 * Документ профиля, наоборот, рождается уже заполненным — и рождается у ОБЕИХ
 * площадок одинаково. Одна рассылка закрывает и сайт, и приложение, ровно как
 * у `notifyBookingCreated`.
 *
 * ⚠️ Оборотная сторона: если регистрация оборвалась между созданием учётки и
 * записью профиля, уведомления не будет. Это не потеря — такой записи и в
 * списке «Люди» нет, рассказывать модератору не о чем.
 *
 * ## Как доходит до телефона
 *
 * Пуш отсюда не отправляется. Мы только кладём документ в
 * `users/{uid}/notifications`, а дальше работает `onNotificationCreated`: он и
 * шлёт FCM на все устройства человека. Поэтому правок в приложении рассылка не
 * требует — ни новой сборки, ни нового кода отправки.
 *
 * ⚠️ Звук обычный, системный: своего канала для этого вида никто не выбирал, а
 * свалить его в «Rezervasiyalar» значило бы соврать человеку в системных
 * настройках телефона. Так же поступают все виды, кроме брони.
 *
 * ## Сколько этого будет
 *
 * Модераторов двое, регистраций — 46 за последние тридцать дней, то есть
 * полтора уведомления в день каждому. Повод для отдельного вида, а не для
 * тихой записи в журнал.
 */

/** Сколько символов имени и почты показываем, чтобы строка не разъезжалась. */
const MAX_FIELD = 60;

interface ProfileData {
  name?: unknown;
  email?: unknown;
  phone?: unknown;
}

/** Строка из документа, подрезанная и без краевых пробелов. Не строка — пусто. */
function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > MAX_FIELD ? `${trimmed.slice(0, MAX_FIELD)}…` : trimmed;
}

export async function notifyUserRegistered(userId: string, profile: ProfileData): Promise<void> {
  const db = admin.firestore();

  const name = text(profile.name);
  const email = text(profile.email);
  const phone = text(profile.phone);

  // Модераторы — по полю в профиле. Настоящее право живёт в заявке токена, и
  // список по полю может оказаться неполным; из заявки его не достать, и ровно
  // так же ищут адресатов рассылка о бронях и рассылка жалоб на комментарии.
  const moderators = await db.collection('users').where('isModerator', '==', true).get();

  const writes = moderators.docs
    // Самому новичку не шлём. Случай редкий — модератором становятся скриптом,
    // уже имея учётку, — но проверка здесь бесплатна, а уведомление «вы
    // зарегистрировались» выглядело бы поломкой.
    .filter((moderator) => moderator.id !== userId)
    .map((moderator) =>
      moderator.ref.collection('notifications').add({
        type: 'newUser',
        userId: moderator.id,
        read: false,
        // ⚠️ По-английски, как и все остальные: текст пишет сервер, а язык
        // читателя в этот миг неизвестен. Приложение показывает свой заголовок
        // по виду уведомления, сайт — этот.
        title: 'New user registered',
        message: [name, email, phone].filter(Boolean).join(' · ') || 'A new account was created',
        relatedUserId: userId,
        relatedUserName: name,
        relatedUserEmail: email,
        relatedUserPhone: phone,
        createdAt: new Date().toISOString(),
      })
    );

  await Promise.all(writes);
}
