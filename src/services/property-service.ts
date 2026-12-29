import {
  collection,
  doc,
  getDocs,
  getDoc,
  getCountFromServer,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where
} from 'firebase/firestore'
import { ref, uploadBytes, deleteObject, getDownloadURL } from 'firebase/storage'
import { auth } from '../lib/firebase/client'
import { compressPropertyImage } from '../utils/image-compression'
import { validatePropertyImage } from './file-validation'
import { db, storage } from '../lib/firebase/client'
import { Property, Comment } from '@birklik/core/types'
import { describeFailure, reportSubmit } from './diagnostics-service'
import * as logger from './logger'
import {normalizePropertyImageUrls, storagePathFromImageSource} from '../lib/images'
import {pickLocalized} from '@birklik/core/utils/localized'

const COLLECTION_NAME = 'properties'

const mapDocToProperty = (snapshotDoc: { id: string; data: () => unknown }): Property => {
  const data = snapshotDoc.data() as Omit<Property, 'id'>
  return normalizePropertyImageUrls({
    id: snapshotDoc.id,
    ...data
  })
}

// matchesSearch удалена вместе с getProperties — использовалась только там.

// getProperties и getAllPremiumProperties удалены (2026-08-31).
//
// Обе не вызывались ниоткуда: публичные списки давно собирает сервер через
// REST-клиент (src/app/queries.ts, kiraye/[city]/queries.ts). Их собственная
// сортировка по тарифу к тому же расходилась с общей: премиум считался
// действующим по одному лишь listingTier, без проверки срока.

/**
 * Fetch a single property by its Firestore document ID
 * @param {string} id - The unique property document identifier
 * @returns {Promise<Property | null>} Property object or null if not found
 * @throws {Error} On Firestore query failure
 * @example
 * const property = await getPropertyById('prop_123')
 * if (property) console.log(property.title)
 */
export const getPropertyById = async (id: string): Promise<Property | null> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, id)
    const docSnap = await getDoc(docRef)

    if (docSnap.exists()) {
      return mapDocToProperty(docSnap)
    }
    return null
  } catch (error) {
    logger.error('Error getting property:', error)
    return null
  }
}

/**
 * Retrieve all properties owned by a specific user
 * @param {string} ownerId - The user/owner Firestore ID
 * @returns {Promise<Property[]>} Array of properties owned by user, ordered by creation date (newest first)
 * @throws {Error} On Firestore query failure
 * @example
 * const myProperties = await getPropertiesByOwner('user_456')
 */
export const getPropertiesByOwner = async (ownerId: string): Promise<Property[]> => {
  try {
    const q = query(
      collection(db, COLLECTION_NAME),
      where('ownerId', '==', ownerId)
    )
    const snapshot = await getDocs(q)

    // ⚠️ Порядок задаётся В ПАМЯТИ, а не `orderBy('createdAt')`. Firestore при
    // сортировке МОЛЧА выбрасывает документы, у которых поля сортировки нет
    // вовсе, — отказа не будет, запись просто не придёт. Здесь это значило бы,
    // что у человека из его же кабинета пропало объявление. Пункт 16 аудита
    // 2026-12-24; ровно так же и по той же причине устроены `getAllBookings` и
    // `getPendingProperties`.
    return snapshot.docs
      .map(mapDocToProperty)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  } catch (error) {
    logger.error('Error getting user properties:', error)
    return []
  }
}

/**
 * Create a new property listing with optional image uploads
 * @param {Omit<Property, 'id' | 'createdAt' | 'updatedAt'>} property - Property data (excluding id, timestamps)
 * @param {File[]} [imageFiles] - Optional image files to upload to Firebase Storage
 * @returns {Promise<Property | null>} Created property with id and timestamps, or null on failure
 * @throws {Error} On Firestore write or image upload failure
 * @example
 * const newProp = await createProperty({
 *   title: { az: 'Apartment', en: 'Apartment' },
 *   price: { daily: 50 },
 *   ownerId: 'user_123'
 * })
 */
export const createProperty = async (
  property: Omit<Property, 'id' | 'createdAt' | 'updatedAt'>,
  imageFiles?: File[],
  /**
   * Донесение о том, чем кончилась подача. **Необязательно и по умолчанию
   * выключено** — у этой функции есть и другие вызывающие (правка модератором,
   * служебные сценарии), и начинать доносить за них всех незачем. Доносит тот,
   * кто передал код: сейчас это форма подачи в кабинете.
   *
   * ⚠️ Отчёт собирается ЗДЕСЬ, а не у вызывающего, по одной причине: загрузка
   * снимков живёт внутри этой функции, и только отсюда видно, на чём именно
   * оборвалось — на фотографиях или на записи документа. Снаружи виден лишь
   * `null`, из которого непонятно ничего. Ровно этой разницы не хватило в
   * разборе 21 ноября.
   */
  diagnostics?: {code: string; tier?: string}
): Promise<Property | null> => {
  const startedAt = Date.now()
  let step: 'photos' | 'saving' = 'photos'
  // Что уже легло в хранилище. Нужно для уборки, если запись объявления сорвётся
  // — см. `catch` ниже.
  let imageUrls: string[] = []
  try {
    // Upload images if provided
    if (imageFiles && imageFiles.length > 0) {
      imageUrls = await uploadPropertyImages(imageFiles)
    }

    const now = new Date().toISOString()

    // Clean up undefined values - Firestore doesn't accept undefined
    const cleanedProperty = Object.fromEntries(
      Object.entries(property).filter(([_, value]) => value !== undefined)
    ) as Omit<Property, 'id' | 'createdAt' | 'updatedAt'>

    const propertyData = {
      ...cleanedProperty,
      isActive: cleanedProperty.isActive ?? true,
      images: imageUrls.length > 0 ? imageUrls : property.images,
      createdAt: now,
      updatedAt: now,
    }

    step = 'saving'
    const docRef = await addDoc(collection(db, COLLECTION_NAME), propertyData)

    if (diagnostics) {
      void reportSubmit({
        outcome: 'success',
        code: diagnostics.code,
        step,
        photosTotal: imageFiles?.length,
        photosDone: imageUrls.length,
        durationMs: Date.now() - startedAt,
        tier: diagnostics.tier,
        propertyId: docRef.id
      })
    }

    return { id: docRef.id, ...propertyData } as Property
  } catch (error) {
    logger.error('Error creating property:', error)

    // ⚠️⚠️ **Прибираем за собой: снимки уже в хранилище, а объявления нет.**
    //
    // Снимки грузятся ДО создания документа, значит сорвавшаяся запись
    // оставляет их ничьими. Повтор грузит новый комплект — имя файла строится
    // из `Date.now()`, — и при настойчивом человеке их набираются десятки.
    //
    // Раньше их подбирала только недельная уборка, и то через 30 дней. А пока
    // они лежат, они ОТКРЫТЫ НА ЧТЕНИЕ по прямой ссылке: правила хранилища
    // разрешают читать `properties/**` всем. Аудит 2026-12-24, пункт 14.
    //
    // ⚠️ Уборка не должна заслонить саму беду: её отказ только пишется в журнал,
    // а наверх по-прежнему уходит `null` с донесением о настоящей причине.
    if (imageUrls.length > 0) {
      try {
        const cleanup = await deletePropertyImages(imageUrls)
        logger.warn(
          `createProperty: подача сорвалась, убрано снимков ${cleanup.deleted.length} из ${imageUrls.length}`,
          cleanup.failed
        )
      } catch (cleanupError) {
        logger.error('createProperty: не удалось убрать снимки сорвавшейся подачи', cleanupError)
      }
    }

    // ⚠️ Возвращаемое значение НЕ меняется: вызывающие рассчитывают на `null`,
    // и переделывать их ради донесения нельзя. Причина теперь не теряется, но
    // уезжает отдельным путём — к нам, а не наружу.
    if (diagnostics) {
      void reportSubmit({
        outcome: 'error',
        code: diagnostics.code,
        step,
        photosTotal: imageFiles?.length,
        durationMs: Date.now() - startedAt,
        tier: diagnostics.tier,
        ...describeFailure(error)
      })
    }
    return null
  }
}

/**
 * Update property fields with optional new image uploads
 * @param {string} id - Property Firestore document ID
 * @param {Partial<Property>} updates - Partial property object with fields to update
 * @param {File[]} [newImageFiles] - Optional new image files to upload and append
 * @returns {Promise<boolean>} True on success, false on failure
 * @throws {Error} On Firestore update or image upload failure
 * @example
 * const success = await updateProperty('prop_789', { price: { daily: 75 } })
 */
export const updateProperty = async (
  id: string,
  updates: Partial<Property>,
  newImageFiles?: File[],
  // Итог уборки снимков. Отдельным обратным вызовом, а не в ответе: запись в
  // базу прошла успешно, и объявление сохранено — падать тут не из-за чего.
  // Но и молчать нельзя, иначе повторится история с чужими снимками модератора.
  onImageCleanup?: (result: ImageCleanupResult) => void
): Promise<boolean> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, id)
    const current = await getDoc(docRef)
    const currentData = current.exists()
      ? normalizePropertyImageUrls(current.data() as Property)
      : null

    // Upload new images if provided
    let newImageUrls: string[] = []
    if (newImageFiles && newImageFiles.length > 0) {
      newImageUrls = await uploadPropertyImages(newImageFiles)
    }

    // Clean up undefined values - Firestore doesn't accept undefined
    const cleanedUpdates = Object.fromEntries(
      Object.entries(updates).filter(([_, value]) => value !== undefined)
    ) as Partial<Property>
    if (cleanedUpdates.images) {
      cleanedUpdates.images = normalizePropertyImageUrls({images: cleanedUpdates.images}).images || []
    }

    const finalImages = [...(cleanedUpdates.images || currentData?.images || []), ...newImageUrls]

    const updateData = {
      ...cleanedUpdates,
      ...(newImageUrls.length > 0 && { images: finalImages }),
      updatedAt: new Date().toISOString()
    }

    await updateDoc(docRef, updateData)

    // Фото, убранные из массива при редактировании, удаляем из Storage — иначе
    // файлы остаются висеть навсегда. Только после успешной записи: если
    // updateDoc упадёт, объявление продолжит ссылаться на эти же URL.
    const removedImages = (currentData?.images || []).filter(
      (url) => !finalImages.includes(url)
    )
    if (removedImages.length > 0) {
      // ⚠️ Уборка и оповещение — ДВА отдельных действия, и слить их в
      // `onImageCleanup?.(await deletePropertyImages(...))` нельзя. Необязательный
      // вызов не вычисляет аргументы: нет обработчика — не будет и удаления.
      // Так я и сломал уборку везде, кроме страницы модератора; поймал старый
      // тест «deletes removed images only after the publication update succeeds».
      const cleanup = await deletePropertyImages(removedImages)
      onImageCleanup?.(cleanup)
    }

    return true
  } catch (error) {
    logger.error('Error updating property:', error)
    return false
  }
}

/**
 * Удаление объявления вместе с фотографиями, бронями и запросами на отмену.
 *
 * Зовут отсюда двое: владелец из своего кабинета (`listings-tab.tsx`) и
 * модератор из разбора (`moderation-queue.tsx`). Права у них разные, и на этом
 * функция ломалась.
 *
 * ⚠️ **Владельцу запрещено искать запросы отмены по одному `bookingId`.**
 * Firestore проверяет правила по УСЛОВИЯМ запроса, а не по найденным
 * документам: правило смотрит в `ownerId`, значит и запрос обязан. Прежний код
 * искал только по `bookingId` — для модератора это разрешено, а у владельца
 * запрос отклонялся, исключение обрывало всю функцию, и **объявление с
 * бронями владелец удалить не мог вовсе**: кабинет отвечал «не удалось».
 * Закреплено тестом «ЗАПРЕЩЕНО владельцу искать по одному bookingId» в
 * `tests/rules/cancellation-requests.test.ts`.
 *
 * Поэтому запрос строится по тому, кто пришёл: владелец берёт свои запросы
 * одной выборкой по `ownerId`, модератор — по каждой брони отдельно.
 *
 * ⚠️ Порядок шагов менять нельзя: брони удаляются ДО объявления. Правило
 * удаления брони читает документ объявления через `get()`, чтобы узнать
 * владельца; снеси мы объявление первым — `get()` вернёт пустоту, и владелец
 * потеряет право на собственные брони.
 *
 * @param id идентификатор документа объявления
 * @returns true при успехе, false при любой ошибке (она уходит в журнал)
 */
export const deleteProperty = async (id: string): Promise<boolean> => {
  try {
    const property = await getPropertyById(id)

    const bookingsSnapshot = await getDocs(
      query(collection(db, 'bookings'), where('propertyId', '==', id))
    )

    // ⚠️ Здесь же подчищались связанные запросы отмены из `cancellationRequests`
    // — отдельной выборкой по владельцу, а для модератора ещё и запросом на
    // КАЖДУЮ бронь. Коллекции больше нет: состояние отмены и раньше жило в самой
    // брони, а читателей у неё не было ни на одной площадке. Пункт 23 аудита
    // 2026-12-24.
    for (const bookingDoc of bookingsSnapshot.docs) {
      await deleteDoc(bookingDoc.ref)
    }

    await deleteDoc(doc(db, COLLECTION_NAME, id))

    // ⚠️⚠️ **Снимки убираются ПОСЛЕДНИМИ, после самого объявления.**
    //
    // Прежде они шли ПЕРВЫМИ — до броней, до запросов отмены и до документа. А
    // между ними есть на чём сорваться: модератор уже получал `permission-denied`
    // на запросах отмены (разбор в шапке `cleanupCancellationRequests`). Любой
    // такой отказ — и функция возвращает `false`, человек видит «не удалось», а
    // снимков уже нет: объявление остаётся на витрине с битыми картинками, и
    // видно это всем.
    //
    // Порядок развёрнут 27.12.2026 (аудит, пункт 13). Ошибаться надо в эту
    // сторону: брошенные файлы подберёт недельная уборка ничьих снимков — она
    // для того и есть, — а объявление с битыми картинками на витрине подобрать
    // нечем.
    //
    // ⚠️ Отказ уборки файлов НЕ отменяет удаления: объявления уже нет, и
    // возвращать `false` было бы неправдой. Тот же вывод в соседней
    // `updateProperty`, где снимки убираются только после успешной записи.
    if (property?.images) {
      const cleanup = await deletePropertyImages(property.images)
      if (cleanup.failed.length > 0) {
        logger.warn(
          `deleteProperty ${id}: объявления нет, но ${cleanup.failed.length} снимков осталось`,
          cleanup.failed
        )
      }
    }

    return true
  } catch (error) {
    logger.error('Error deleting property:', error)
    return false
  }
}

/**
 * Upload property images to Firebase Storage
 * @param {File[]} files - Array of image files to upload
 * @returns {Promise<string[]>} Array of same-origin image API URLs
 * @throws {Error} On storage upload failure (individual errors logged to console)
 * @example
 * const urls = await uploadPropertyImages([imageFile1, imageFile2])
 */
export const uploadPropertyImages = async (files: File[]): Promise<string[]> => {
  const userId = auth.currentUser?.uid
  if (!userId) throw new Error('User not authenticated')

  const urls: string[] = []

  for (const file of files) {
    try {
      // Проверка стоит здесь, а не в форме: путей загрузки несколько (кабинет,
      // редактор модератора), и обойти общий для них шаг нельзя. Раньше модуль
      // проверки вызывался только из тестов, а отказ приходил от Storage — без
      // объяснения, что именно не так с файлом.
      const check = validatePropertyImage(file)
      if (!check.valid) {
        throw new Error(check.error || 'Invalid image file')
      }

      const compressed = await compressPropertyImage(file)
      const timestamp = Date.now()
      const fileName = `properties/${userId}/${timestamp}_${compressed.name}`
      const storageRef = ref(storage, fileName)

      await uploadBytes(storageRef, compressed)
      // Полный адрес с токеном, а не путь /api/images: база общая с сайтом на
      // Vite, где такого маршрута нет, а Storage без токена отбивает App Check.
      // На чтении ссылка переписывается через normalizePropertyImageUrls.
      urls.push(await getDownloadURL(storageRef))
    } catch (error) {
      // Раньше сбой просто логировался, и файл молча пропадал: объявление
      // сохранялось с меньшим числом фотографий, а человек об этом не узнавал.
      logger.error('Error uploading image:', error)
      throw error instanceof Error ? error : new Error('Image upload failed')
    }
  }

  return urls
}

/** Чем закончилась попытка убрать снимки из хранилища. */
export type ImageCleanupResult = {
  deleted: string[]
  failed: {url: string; reason: string}[]
}

/**
 * Удаление снимков объявления из хранилища по их адресам.
 *
 * ⚠️ **Раньше отсюда не выходило НИЧЕГО.** Возвращалась пустота, отказ уходил в
 * журнал, а неразобранный адрес не давал даже записи в журнале — `if (path)`
 * молча пропускал его. Из-за этого две ошибки прожили незамеченными:
 *
 *  1. модератор убирал снимок у чужого объявления — правила отбивали по `uid`,
 *     файл оставался в хранилище и был открыт на чтение по прямой ссылке;
 *  2. полный адрес прокси `https://birklik.az/api/images/...` не разбирался, и
 *     снимки удалённого объявления оставались навсегда.
 *
 * Обе чинились в другом месте, но **увидеть их было нечем**: на экране всё
 * выглядело успешно. Поэтому теперь возвращается итог, а зовущий решает, что с
 * ним делать. Исключение по-прежнему не бросается: один непослушный файл не
 * должен рушить сохранение объявления.
 *
 * @example
 * const {failed} = await deletePropertyImages(['/api/images/properties/user/photo.webp'])
 */
export const deletePropertyImages = async (urls: string[]): Promise<ImageCleanupResult> => {
  const result: ImageCleanupResult = {deleted: [], failed: []}

  for (const url of urls) {
    const path = storagePathFromImageSource(url)

    if (!path) {
      // Неразобранный адрес — это не «нечего удалять», а незамеченная потеря.
      result.failed.push({url, reason: 'адрес не разобрался'})
      continue
    }

    try {
      await deleteObject(ref(storage, path))
      result.deleted.push(path)
    } catch (error) {
      result.failed.push({url, reason: error instanceof Error ? error.message : String(error)})
    }
  }

  if (result.failed.length > 0) {
    logger.warn(
      `Не удалось убрать ${result.failed.length} из ${urls.length} снимков`,
      result.failed
    )
  }

  return result
}

// getPendingProperties удалена 29.12.2026 (пункт 26 аудита). Единственным её
// зовущим была модераторка, а та теперь отбирает ожидающие из полного списка
// объявлений, который и так читает. Отдельный запрос к той же коллекции ради
// подмножества — это было третье чтение `properties` за одно открытие.

/**
 * Get all published properties for moderation
 * @returns {Promise<Property[]>} Array of all published properties
 */
export const getAllProperties = async (): Promise<Property[]> => {
  try {
    const snapshot = await getDocs(collection(db, COLLECTION_NAME))

    // ⚠️ Тоже в памяти, и здесь это важнее всего: раздел называется «Все
    // объявления», а `orderBy` тихо отдавал НЕ ВСЕ. Приложение в том же
    // разделе сортировало в памяти (`moderation-service.ts`), так что списки
    // у модератора на сайте и на телефоне расходились — причём молча.
    return snapshot.docs
      .map(mapDocToProperty)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  } catch (error) {
    logger.error('Error getting all properties:', error)
    return []
  }
}

/**
 * Get count of properties pending moderation
 * @returns {Promise<number>} Count of properties with status 'pending'
 */
export const getPendingModerationCount = async (): Promise<number> => {
  try {
    const q = query(
      collection(db, COLLECTION_NAME),
      where('status', '==', 'pending')
    )
    // ⚠️ `getCountFromServer`, а не `getDocs(...).size`. Раньше здесь
    // СКАЧИВАЛИСЬ ПОЛНЫЕ документы объявлений — со всеми снимками, отзывами и
    // описанием, — только чтобы посчитать их количество. И скачивались каждые
    // тридцать секунд, пока у модератора открыта вкладка. Счёт стоит одно
    // чтение на каждую тысячу записей вместо чтения на документ. Пункт 25
    // аудита 2026-12-24.
    const snapshot = await getCountFromServer(q)
    return snapshot.data().count
  } catch (error) {
    logger.error('Error getting pending moderation count:', error)
    return 0
  }
}

/**
 * Approve a pending property and make it publicly visible
 * @param {string} id - Property Firestore document ID
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 * @throws {Error} On Firestore update failure
 * @example
 * const approved = await approveProperty('prop_456')
 */
export const approveProperty = async (id: string): Promise<boolean> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, id)
    const current = await getDoc(docRef)

    if (!current.exists()) {
      return false
    }

    const currentData = current.data() as Partial<Property>

    // Одобрять можно только то, что действительно ждёт модерации. Проверки не
    // было, а страница проверки открывается по прямой ссылке с любым id — так
    // черновик неоплаченного VIP/Premium можно было активировать в обход оплаты.
    if (currentData.status !== 'pending') {
      logger.warn(`Property ${id} is not pending moderation (status: ${currentData.status})`)
      return false
    }

    await updateDoc(docRef, {
      status: 'active',
      isFeatured: currentData.listingTier === 'premium',
      updatedAt: new Date().toISOString()
    })

    return true
  } catch (error) {
    logger.error('Error approving property:', error)
    return false
  }
}

/**
 * Reject a pending property - removes it from moderation queue
 * @param {string} id - Property Firestore document ID
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 * @throws {Error} On Firestore update failure
 * @example
 * const rejected = await rejectProperty('prop_456')
 */
export const rejectProperty = async (id: string): Promise<boolean> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, id)
    const current = await getDoc(docRef)

    if (!current.exists()) {
      return false
    }

    const data = current.data() as Property
    if (data.images?.length) {
      await deletePropertyImages(data.images)
    }

    // Брони удаляемого объявления уходят вместе с ним. Раньше их чистил только
    // deleteProperty, а отклонение оставляло висеть: в базе так осели брони,
    // ссылающиеся на несуществующие объявления, и вкладка модерации показывала
    // их с подписью «объявление удалено».
    const bookingsSnapshot = await getDocs(
      query(collection(db, 'bookings'), where('propertyId', '==', id))
    )
    for (const bookingDoc of bookingsSnapshot.docs) {
      await deleteDoc(bookingDoc.ref)
    }

    await deleteDoc(docRef)
    return true
  } catch (error) {
    logger.error('Error rejecting property:', error)
    return false
  }
}

/**
 * Add a comment to a property
 * @param {string} propertyId - Property Firestore document ID
 * @param {string} userId - User Firestore ID making the comment
 * @param {string} userName - Display name of the commenter
 * @param {string | undefined} userAvatar - Optional URL to user's avatar image
 * @param {string} text - Comment text content
 * @param {string} csrfToken - CSRF token for validation
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 */
// addCommentToProperty удалена (2026-08-31): комментарии пишет серверный экшен
// `addCommentAction`, эта версия не вызывалась ниоткуда.

/**
 * Add a reply to an existing comment
 * @param {string} propertyId - Property Firestore document ID
 * @param {string} parentCommentId - Parent comment ID
 * @param {string} userId - User Firestore ID
 * @param {string} userName - User name
 * @param {string} userAvatar - User avatar URL
 * @param {string} text - Reply text
 * @returns {Promise<boolean>} True on success, false if property or parent comment not found
 */
// addReplyToComment удалена (2026-08-31): ответы пишет серверный экшен
// `addReplyAction`, эта версия не вызывалась ниоткуда.

/**
 * Toggle like status for a property by a user
 * @param {string} propertyId - Property Firestore document ID
 * @param {string} userId - User Firestore ID performing the like toggle
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 * @throws {Error} On Firestore update failure
 * @example
 * const toggled = await toggleLikeProperty('prop_111', 'user_456')
 */
// toggleLikeProperty удалена (2026-08-31): не вызывалась ниоткуда, а правила
// Firestore после чистки и не пропустили бы запись в `likes` из браузера.

// addRatingToProperty и getUserRatingForProperty удалены (2026-08-31).
//
// Обе не вызывались ниоткуда — оценки давно ставит серверный экшен
// `addRatingAction` на странице объявления, а «своя» оценка приходит из
// `property/[id]/queries.ts`. Опасна была именно мёртвая версия: проверку
// «бронировал ли вообще» она делала в try/catch и при любом сбое писала в лог
// «Could not verify booking status, allowing rating anyway» — то есть пропускала
// оценку от человека без брони. Живой экшен в том же случае просто отказывает.

/**
 * Delete a comment from a property
 * @param {string} propertyId - Property Firestore document ID
 * @param {string} commentId - Comment ID to delete
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 * @throws {Error} On Firestore update failure
 * @example
 * const deleted = await deleteCommentFromProperty('prop_222', 'comment_123')
 */
export const deleteCommentFromProperty = async (
  propertyId: string,
  commentId: string
): Promise<boolean> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, propertyId)
    const current = await getDoc(docRef)

    if (!current.exists()) {
      return false
    }

    const currentData = current.data() as Property
    const comments = currentData.comments || []

    const updatedComments = comments.filter(comment => comment.id !== commentId)

    await updateDoc(docRef, {
      comments: updatedComments,
      updatedAt: new Date().toISOString()
    })

    return true
  } catch (error) {
    logger.error('Error deleting comment:', error)
    return false
  }
}

/**
 * Increment the view count for a property
 * @param {string} propertyId - Property Firestore document ID
 * @returns {Promise<boolean>} True on success, false if property not found or update fails
 * @throws {Error} On Firestore update or increment failure
 * @example
 * const incremented = await incrementPropertyViews('prop_333')
 */
// incrementPropertyViews удалена (2026-08-31). Не вызывалась ниоткуда, и хорошо:
// она читала счётчик и записывала «прочитанное плюс один», то есть теряла
// просмотры при одновременных заходах. Живой путь — `recordPropertyView` на
// сервере, он использует атомарный increment Firestore.

export interface CommentWithProperty {
  comment: Comment
  propertyId: string
  propertyTitle: string
}

/**
 * Отзывы для разбора — ИЗ УЖЕ ПРОЧИТАННЫХ объявлений, без своего запроса.
 *
 * ⚠️ Раньше это была выборка: `where('status','==','active')` с `limit(500)`.
 * То есть модераторка читала коллекцию `properties` ТРИЖДЫ за одно открытие —
 * ожидающие, активные ради отзывов и все подряд, — и ещё раз на каждое
 * обновление списка. Пункт 26 аудита 2026-12-24.
 *
 * ⚠️ Заодно ушёл молчаливый предел в пятьсот (пункт 30). Он не отказывал и не
 * предупреждал: стань активных объявлений больше пятисот — отзывы с остальных
 * просто не попали бы в очередь, и узнать об этом было бы неоткуда. Замер
 * 24.12.2026: 81 активное, запас шестикратный, то есть снова заряженное ружьё.
 *
 * ⚠️ Отбор по `status === 'active'` СОХРАНЁН и здесь. Он не случайный: отзывы
 * разбирают у объявлений на витрине, а у снятых, отклонённых и черновиков их
 * показывать незачем — модератор утонул бы в записях, которых никто не видит.
 *
 * Чистая функция: ни запросов, ни отказов. Отказ чтения остался в одном месте —
 * у `getAllProperties`, которая модераторке нужна и так.
 */
export const commentsForModeration = (properties: Property[]): CommentWithProperty[] => {
  const allComments: CommentWithProperty[] = []

  for (const property of properties) {
    if (property.status !== 'active') continue

    for (const comment of property.comments || []) {
      allComments.push({
        comment,
        propertyId: property.id,
        // Цепочка отступления — общая (`az → en → ru`), чтобы не расходилась с
        // остальными местами. Язык сюда не передаётся: это служба, не экран.
        // Пункт 34 аудита 2026-12-24.
        propertyTitle: pickLocalized(property.title, 'az') || 'Unknown'
      })
    }
  }

  return allComments.sort((a, b) =>
    new Date(b.comment.createdAt).getTime() - new Date(a.comment.createdAt).getTime()
  )
}
