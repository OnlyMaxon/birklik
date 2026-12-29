// Разбор адресов картинок переехал в общий пакет: приложению нужен тот же
// разбор, а копия неизбежно разошлась бы с этой. Здесь остаётся только то, что
// относится к форме документов сайта.
//
// Сайт вызывает без origin и получает прежний относительный путь: он живёт на
// одном домене с прокси. Приложение передаёт домен явно — см. комментарий в
// core/src/utils/images.ts.
export {
  storagePathFromImageSource,
  imageUrlFromStoragePath,
  toImageApiUrl
} from '@birklik/core/utils/images'

import {toImageApiUrl} from '@birklik/core/utils/images'

type ImageComment = {userAvatar?: string; replies?: ImageComment[]}
type ImageProperty = {images?: string[]; comments?: ImageComment[]}

function normalizeComment(comment: ImageComment): ImageComment {
  return {
    ...comment,
    userAvatar: toImageApiUrl(comment.userAvatar),
    ...(comment.replies ? {replies: comment.replies.map(normalizeComment)} : {})
  }
}

/** Normalize images loaded from old Firestore records without mutating them. */
export function normalizePropertyImageUrls<T extends ImageProperty>(property: T): T {
  return {
    ...property,
    ...(property.images ? {images: property.images.map(url => toImageApiUrl(url) || url)} : {}),
    ...(property.comments ? {comments: property.comments.map(normalizeComment)} : {})
  }
}

/**
 * Заглушка «фотографии нет» — НАРИСОВАННАЯ НА МЕСТЕ, без единого запроса.
 *
 * ⚠️ Раньше восемь мест подставляли `https://via.placeholder.com/...`, три из
 * них публичные: витрина, всплывашка на карте и галерея объявления. Чужой
 * службе при каждой отрисовке уходил адрес посетителя и страница, с которой он
 * пришёл; договора обработки с ней нет, а ответить она может и отказом — тогда
 * вместо заглушки посетитель видел бы сломанную картинку. Пункт 24 аудита
 * 2026-12-24.
 *
 * ⚠️ Та же ошибка уже чинилась для АВАТАРОВ: `ui-avatars.com` получал
 * настоящие имена людей прямо в адресе. Вывод тогда сделали для аватаров и не
 * применили к заглушкам объявлений — см. `isPlaceholderAvatar` в
 * `core/src/utils/images.ts`, там же разбор про анкету Google Play.
 *
 * Это `data:`-адрес, то есть картинка едет внутри самой страницы. `svg`
 * выбран ради размера и того, что он тянется под любое место: витрина просила
 * 400×300, галерея — 900×600, разметка у всех разная. `OptimizedImage` такие
 * адреса уже узнаёт и не пытается их оптимизировать.
 *
 * ⚠️ Цвета заданы прямо в разметке, без переменных темы: внутри `data:`-адреса
 * CSS страницы не действует. Серый подобран так, чтобы читался и на светлой, и
 * на тёмной.
 */
export const NO_IMAGE_PLACEHOLDER =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">' +
      '<rect width="400" height="300" fill="#e9ecef"/>' +
      '<g fill="none" stroke="#adb5bd" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="140" y="110" width="120" height="90" rx="8"/>' +
      '<circle cx="172" cy="140" r="11"/>' +
      '<path d="M146 186l38-34 30 26 22-18 30 26"/>' +
      '</g>' +
    '</svg>'
  )
