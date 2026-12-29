// Проверка файлов перед загрузкой в Storage.
//
// До этого модуль вызывался только из тестов: приложение грузило что угодно, а
// тип и размер отбивали правила Storage — пользователь вместо понятного текста
// получал невнятный отказ хранилища. Теперь проверка стоит на самом пути
// загрузки, поэтому и правила здесь должны быть посильными для живых имён файлов.
//
// ⚠️⚠️ **Проверяется ИСХОДНЫЙ файл, а в Storage уезжает другой.**
// `compressPropertyImage` пересобирает картинку через canvas в 900×675 и
// кодирует в webp (при отказе браузера — в jpeg), выставляя имя и тип по
// фактическому содержимому. То есть в хранилище попадает webp на ~60 КБ, чем бы
// ни был исходник.
//
// Из этого следуют два правила, на которых модуль и построен:
//
//   1. Тип исходника сам по себе неважен — важно, умеет ли его раскодировать
//      браузер. Поэтому HEIC с айфона здесь ПРИНИМАЕТСЯ: canvas раскодирует его
//      там, где кодек даёт система, а дальше он всё равно станет webp.
//   2. Предел размера исходника — это защита БРАУЗЕРА от разбора неподъёмной
//      картинки, а не защита хранилища. Размер того, что реально уедет,
//      проверяется после сжатия (`assertUploadSize` в `property-service.ts`).
//
// Разбор, из-за которого это переписано: 22.12.2026 один человек двадцать раз
// подряд получил отказ на подаче с 18–19 фотографиями — `image/heic` не входил
// в список, а пакетная проверка роняет весь набор из-за одного файла. Донесения
// ELAN-5PJX и ещё девятнадцать.

/** Почему файл отвергнут. Нужен интерфейсу, чтобы назвать причину на своём языке. */
export type FileRejectionReason =
  | 'type'
  | 'size'
  | 'name-empty'
  | 'name-too-long'
  | 'name-characters'
  | 'no-files'

export interface FileValidationResult {
  valid: boolean
  /** Английский текст для журнала и донесения об ошибке. Человеку не показывается. */
  error?: string
  /** Машинный код причины. По нему интерфейс выбирает перевод. */
  reason?: FileRejectionReason
  /** Имя негодного файла — человеку надо знать, какой именно убрать. */
  fileName?: string
}

// ⚠️ HEIC и HEIF здесь ЕСТЬ, а в атрибуте `accept` у поля выбора файлов их
// намеренно НЕТ — и это не рассогласование, а две разные задачи.
//
// `accept` без них заставляет iOS перекодировать снимок в JPEG прямо при
// выборе, то есть до страницы HEIC вообще не доходит. Это главное лечение.
// Но `accept` — подсказка браузеру, а не запрет: файл может приехать
// перетаскиванием или из «Файлов», и тогда он придёт как есть. Для этого случая
// HEIC и принимается здесь — вторым слоем.
const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]

/**
 * Значение атрибута `accept` для полей выбора файлов — **главное лечение беды с
 * HEIC**, и живёт оно здесь, рядом со списком принимаемых типов, чтобы эти два
 * списка расходились осознанно, а не случайно.
 *
 * ⚠️ HEIC сюда НЕ входит намеренно. Со звёздочкой (`image/*`) iOS отдаёт снимок
 * как есть, в HEIC. С явным перечислением он **сам перекодирует его в JPEG при
 * выборе**, и до страницы HEIC не доходит вовсе. Добавь сюда `image/heic` — и
 * перекодировка перестанет происходить, то есть починка отменится.
 *
 * Поля, которые обязаны это использовать: подача и правка объявления
 * (`listing-editor`), правка модератором (`moderator-property-editor`), аватар
 * в профиле (`profile-tab`). Расхождение между ними однажды уже стоило
 * двадцати отказов подряд.
 */
export const IMAGE_INPUT_ACCEPT = 'image/jpeg,image/png,image/webp'

// ⚠️ Двадцать пять мегабайт, а не десять. Десять отвергали законные снимки:
// iOS, перекодируя HEIC с камеры на 48 Мпикс в JPEG, выдаёт 10–20 МБ. Предел
// здесь сторожит разбор картинки в браузере, а не вес в хранилище — тот
// проверяется уже после сжатия, когда файл весит около шестидесяти килобайт.
const MAX_FILE_SIZE = 25 * 1024 * 1024
// Аватар приходит из той же плёнки и той же камеры, поэтому предел тот же.
// Прежние пять мегабайт отвергли бы ровно тот же перекодированный снимок.
const MAX_AVATAR_SIZE = 25 * 1024 * 1024

// Разделители пути, переход на уровень выше и управляющие символы, включая NUL.
// Диапазон задан кодами намеренно: в буквальном виде класс управляющих символов
// легко спутать с «пробел или дефис», а такая опечатка отвергала бы обычные имена.
const DANGEROUS_FILENAME = new RegExp('[/\\\\]|\\.\\.|[\\u0000-\\u001f]')

/**
 * Имя файла: запрещено только то, что действительно опасно в пути хранилища.
 *
 * Прежнее правило требовало `^[a-zA-Z0-9_\-. ]+$` — то есть отвергало любое имя с
 * кириллицей или азербайджанскими буквами: `фото.jpg`, `şəkil.jpg`. Пока проверка
 * не вызывалась, это никому не мешало; включи её в загрузку — и половина здешних
 * телефонов упёрлась бы в отказ на ровном месте.
 *
 * Имя попадает в путь `properties/{uid}/{timestamp}_{name}`, поэтому опасны
 * разделители и управляющие символы, а не алфавит.
 */
function validateFilename(filename: string): FileValidationResult {
  if (!filename || filename.trim() === '') {
    return { valid: false, error: 'Filename is empty', reason: 'name-empty', fileName: filename }
  }
  if (filename.length > 200) {
    return { valid: false, error: 'Filename is too long', reason: 'name-too-long', fileName: filename }
  }
  if (DANGEROUS_FILENAME.test(filename)) {
    return {
      valid: false,
      error: 'Filename contains invalid characters',
      reason: 'name-characters',
      fileName: filename
    }
  }
  return { valid: true }
}

/** Общая часть обеих проверок: отличается только предел размера. */
const validateImage = (file: File, maxSize: number): FileValidationResult => {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return {
      valid: false,
      // Тип печатается как есть: по нему и нашли беду с HEIC.
      error: `Invalid file type. Allowed: ${ALLOWED_IMAGE_TYPES.join(', ')}. Got: ${file.type || '(пусто)'}`,
      reason: 'type',
      fileName: file.name
    }
  }

  if (file.size > maxSize) {
    return {
      valid: false,
      error:
        `File too large. Max: ${Math.round(maxSize / 1024 / 1024)}MB, ` +
        `Got: ${(file.size / 1024 / 1024).toFixed(2)}MB`,
      reason: 'size',
      fileName: file.name
    }
  }

  return validateFilename(file.name)
}

/** Проверяет фотографию объявления: тип, размер, имя файла. */
export const validatePropertyImage = (file: File): FileValidationResult =>
  validateImage(file, MAX_FILE_SIZE)

/** Проверяет аватар. Правила те же: он проходит через то же сжатие. */
export const validateAvatar = (file: File): FileValidationResult =>
  validateImage(file, MAX_AVATAR_SIZE)

/**
 * Пакетная проверка: подходят все файлы или не подходит ни один.
 *
 * Общего ограничения на суммарный вес здесь больше нет. Оно стояло на пяти файлах
 * (`MAX_FILE_SIZE * 5`), тогда как объявление допускает 20 фотографий у Standard и
 * VIP и 30 у Premium — то есть законная загрузка упиралась бы в него сразу.
 * Каждый файл ограничен своим размером, этого достаточно.
 */
export const validateMultipleFiles = (files: FileList | File[], isAvatar = false): FileValidationResult => {
  const fileArray = Array.from(files)

  if (fileArray.length === 0) {
    return { valid: false, error: 'No files selected', reason: 'no-files' }
  }

  const bad = rejectedFiles(fileArray, isAvatar)
  return bad.length > 0 ? bad[0] : { valid: true }
}

/**
 * Все негодные файлы разом, а не первый попавшийся.
 *
 * ⚠️ Нужно именно так, и это из разбора 22.12: человек выбрал девятнадцать
 * снимков, проверка отбила набор целиком из-за формата, а назвать ей было
 * нечего — `validateMultipleFiles` возвращает первую же беду и останавливается.
 * Когда негодны все девятнадцать, сообщение «уберите вот этот» отправляет
 * человека по кругу девятнадцать раз.
 */
export const rejectedFiles = (
  files: FileList | File[],
  isAvatar = false
): FileValidationResult[] => {
  const validator = isAvatar ? validateAvatar : validatePropertyImage
  return Array.from(files)
    .map(file => validator(file))
    .filter(result => !result.valid)
}
