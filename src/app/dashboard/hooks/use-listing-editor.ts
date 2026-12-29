'use client'

import React from 'react'
import {getFunctions, httpsCallable} from 'firebase/functions'
import {useAuth, useLanguage} from '@/components/providers'
import {photoLimitForTier, pricesFromDaily, resolveCityQuery} from '@birklik/core/data'
import {localizedText} from '@birklik/core/utils/localized'
import firebaseApp from '@/lib/firebase/client'
import {createProperty, deleteProperty, getPropertyById, updateProperty} from '@/services'
import {newReportCode} from '@/services/diagnostics-service'
import {rejectedFiles, type FileRejectionReason} from '@/services/file-validation'
import type {Amenity, District, ListingStatus, ListingTier, LocationCategory, Property, PropertyType} from '@birklik/core/types'
import * as logger from '@/services/logger'
import {DEFAULT_COORDINATES, type ListingFormState} from '../components/dashboard-types'

interface GeocodeResult {
  lat: string
  lon: string
}

interface UseListingEditorOptions {
  listings: Property[]
  onEditStarted: () => void
  onSaved: () => void
}

export function useListingEditor({listings, onEditStarted, onSaved}: UseListingEditorOptions) {
  const {user} = useAuth()
  const {language, t} = useLanguage()
  const isEnglish = language === 'en'
  const isRussian = language === 'ru'

  /**
   * Дописать к сообщению об отказе код этой попытки.
   *
   * ⚠️ Подпись берётся из `t.dialog.errorCode` — того же ключа, которым её
   * показывает приложение. Своей копии текста на сайте быть не должно: код
   * человек называет по телефону, и звучать это обязано одинаково, откуда бы он
   * ни подавал.
   */
  const withReportCode = (message: string, code: string) =>
    `${message} ${t.dialog.errorCode.replace('{code}', code)}`

  const [showAddSuccess, setShowAddSuccess] = React.useState(false)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [error, setError] = React.useState('')
  const [selectedFiles, setSelectedFiles] = React.useState<File[]>([])
  const [existingImages, setExistingImages] = React.useState<string[]>([])
  const [editingListingId, setEditingListingId] = React.useState<string | null>(null)
  const [listingCoordinates, setListingCoordinates] = React.useState(DEFAULT_COORDINATES)
  const [isSearchingLocation, setIsSearchingLocation] = React.useState(false)
  const [locationSearchError, setLocationSearchError] = React.useState('')

  // Form state for adding listing
  const [newListing, setNewListing] = React.useState<ListingFormState>({
    title: '',
    description: '',
    listingTier: 'standard' as ListingTier,
    tierPlanDuration: '30days' as '14days' | '30days', // VIP/Premium duration
    type: '' as PropertyType | '',
    district: '' as District | '',
    address: '',
    price: '',
    rooms: '',
    minGuests: '',
    maxGuests: '',
    area: '',
    amenities: [] as Amenity[],
    extraFeatures: [] as string[],
    nearbyPlaces: [] as string[],
    locationCategory: 'rayon' as LocationCategory,
    locationTags: [] as string[],
    city: '',
    contactPhone: ''
  })



  const selectedFilePreviews = React.useMemo(
    () => selectedFiles.map((file) => ({
      name: file.name,
      url: URL.createObjectURL(file)
    })),
    [selectedFiles]
  )

  React.useEffect(() => {
    return () => {
      selectedFilePreviews.forEach((item) => URL.revokeObjectURL(item.url))
    }
  }, [selectedFilePreviews])

  const resetListingForm = React.useCallback(() => {
    setNewListing({
      title: '',
      description: '',
      listingTier: 'standard',
      tierPlanDuration: '30days',
      type: '',
      district: '',
      address: '',
      price: '',
      rooms: '',
      minGuests: '',
      maxGuests: '',
      area: '',
      amenities: [],
      extraFeatures: [],
      nearbyPlaces: [],
      locationCategory: 'rayon',
      locationTags: [],
      city: 'Baku',
      contactPhone: user?.phone || ''
    })
    setSelectedFiles([])
    setExistingImages([])
    setEditingListingId(null)
    setListingCoordinates(DEFAULT_COORDINATES)
    setLocationSearchError('')
  }, [user])

  const handleDeletePhoto = React.useCallback((index: number) => {
    setSelectedFiles(prev => prev.filter((_, i) => i !== index))
  }, [])

  const handleMovePhotoUp = React.useCallback((index: number) => {
    if (index > 0) {
      setSelectedFiles(prev => {
        const newFiles = [...prev]
        const temp = newFiles[index - 1]
        newFiles[index - 1] = newFiles[index]
        newFiles[index] = temp
        return newFiles
      })
    }
  }, [])

  const handleMovePhotoDown = React.useCallback((index: number) => {
    setSelectedFiles(prev => {
      if (index < prev.length - 1) {
        const newFiles = [...prev]
        const temp = newFiles[index]
        newFiles[index] = newFiles[index + 1]
        newFiles[index + 1] = temp
        return newFiles
      }
      return prev
    })
  }, [])

  const handleMoveExistingUp = React.useCallback((index: number) => {
    if (index > 0) {
      setExistingImages(prev => {
        const arr = [...prev]
        ;[arr[index - 1], arr[index]] = [arr[index], arr[index - 1]]
        return arr
      })
    }
  }, [])

  const handleMoveExistingDown = React.useCallback((index: number) => {
    setExistingImages(prev => {
      if (index < prev.length - 1) {
        const arr = [...prev]
        ;[arr[index], arr[index + 1]] = [arr[index + 1], arr[index]]
        return arr
      }
      return prev
    })
  }, [])

  React.useEffect(() => {
    if (!editingListingId && user) {
      setNewListing(prev => ({
        ...prev,
        contactPhone: prev.contactPhone || user.phone
      }))
    }
  }, [editingListingId, user])

  const geocodeCity = async (cityName: string) => {
    if (!cityName) return
    try {
      const resolvedQuery = resolveCityQuery(cityName)
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=az&q=${encodeURIComponent(resolvedQuery)}`
      const res = await fetch(url, { headers: { 'Accept-Language': 'az' } })
      if (!res.ok) return
      const results = (await res.json()) as GeocodeResult[]
      if (!results.length) return
      const lat = Number(results[0].lat)
      const lng = Number(results[0].lon)
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        setListingCoordinates({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) })
      }
    } catch { /* ignore */ }
  }

  const handleSearchLocation = async () => {
    const query = newListing.address.trim()
    if (!query) {
      setLocationSearchError(t.dashboard.enterAddressForSearch)
      return
    }

    setIsSearchingLocation(true)
    setLocationSearchError('')

    try {
      const resolvedQuery = resolveCityQuery(query)
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=az&q=${encodeURIComponent(resolvedQuery)}`
      const response = await fetch(url, {
        headers: {
          'Accept-Language': language === 'en' ? 'en' : language === 'ru' ? 'ru' : 'az'
        }
      })

      if (!response.ok) {
        throw new Error('Geocoding request failed')
      }

      const results = (await response.json()) as GeocodeResult[]

      if (!results.length) {
        setLocationSearchError(t.dashboard.addressNotFound)
        return
      }

      const lat = Number(results[0].lat)
      const lng = Number(results[0].lon)

      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        setLocationSearchError(t.errors.invalidCoordinates)
        return
      }

      setListingCoordinates({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6))
      })
    } catch (searchError) {
      setLocationSearchError(t.dashboard.locationSearchFailed)
    } finally {
      setIsSearchingLocation(false)
    }
  }

  const handleAddListing = async (e: React.FormEvent) => {
    e.preventDefault()

    setIsSubmitting(true)
    setError('')

    // Код этой попытки. Придумывается ДО первого обращения к сети: человек
    // должен увидеть его и тогда, когда донесение до нас не доедет, — а не
    // доезжает оно как раз при обрыве связи. Он называет код по телефону, мы
    // находим по нему запись. Разбор 21 ноября стоил двух суток именно потому,
    // что такого кода не существовало.
    const reportCode = newReportCode()

    // Check if user is authenticated
    if (!user) {
      setError(language === 'en' ? 'Please sign in to add a listing' : language === 'ru' ? 'Пожалуйста, войдите чтобы добавить объявление' : 'Elan əlavə etmək üçün giriş yapın')
      setIsSubmitting(false)
      return
    }

    // Validate title
    if (!newListing.title.trim()) {
      setError(t.listing.createTitle)
      setIsSubmitting(false)
      return
    }

    // Validate type
    if (!newListing.type) {
      setError(t.listing.selectType)
      setIsSubmitting(false)
      return
    }



    // Validate city
    if (!newListing.city) {
      setError(t.listing.selectCity)
      setIsSubmitting(false)
      return
    }

    // Validate price
    if (!newListing.price || Number(newListing.price) <= 0) {
      setError(t.listing.enterPrice)
      setIsSubmitting(false)
      return
    }

    // Validate rooms
    if (!newListing.rooms || Number(newListing.rooms) <= 0) {
      setError(t.listing.enterRooms)
      setIsSubmitting(false)
      return
    }

    // Validate contact information
    if (!newListing.contactPhone.trim()) {
      setError('Telefon nömrəsi daxil edin')
      setIsSubmitting(false)
      return
    }

    // Предел снимков — из общего пакета: те же числа показывает приложение.
    // Литералы 20 и 30 стояли здесь, приложение о них не знало и держало свои
    // 15 на все тарифы, молча отрезая лишние.
    if (selectedFiles.length + existingImages.length > photoLimitForTier(newListing.listingTier)) {
      setError(
        newListing.listingTier === 'premium' ? t.listing.maxImagesPremium : t.listing.maxImagesStandard
      )
      setIsSubmitting(false)
      return
    }

    if (selectedFiles.length + existingImages.length < 5) {
      setError(t.listing.minPhotos)
      setIsSubmitting(false)
      return
    }

    // Негодные файлы называем ЗДЕСЬ, по-человечески и с именами.
    //
    // ⚠️ Проверка в `uploadPropertyImages` остаётся и остаётся главной: путей
    // загрузки несколько, и обойти общий для них шаг нельзя. Но она бросает
    // английский текст, который превращается в общее «не удалось создать
    // объявление» — и 22.12.2026 человек двадцать раз подряд получил именно
    // его, не узнав, что отвергнут HEIC с айфона. Здесь та же проверка работает
    // раньше и только ради объяснения.
    const rejected = rejectedFiles(selectedFiles)
    if (rejected.length > 0) {
      const names = (reason: FileRejectionReason) =>
        rejected.filter(item => item.reason === reason).map(item => item.fileName || '?')
      // Причину берём самую частую: когда с айфона приходят девятнадцать HEIC,
      // говорить надо про формат, а не про первый попавшийся файл.
      const byReason: Array<[FileRejectionReason, string]> = [
        ['type', t.listing.photoRejectedType],
        ['size', t.listing.photoRejectedSize],
        ['name-characters', t.listing.photoRejectedName],
        ['name-too-long', t.listing.photoRejectedName],
        ['name-empty', t.listing.photoRejectedName]
      ]
      const parts = byReason
        .map(([reason, template]) => ({files: names(reason), template}))
        .filter(part => part.files.length > 0)
        .map(part => part.template.replace('{files}', part.files.join(', ')))
      setError(parts.join(' · '))
      setIsSubmitting(false)
      return
    }

    const descriptionWordCount = newListing.description.trim().split(/\s+/).filter(Boolean).length
    if (newListing.listingTier === 'standard' && descriptionWordCount > 300) {
      setError(t.listing.maxWordsStandard)
      setIsSubmitting(false)
      return
    }

    if (!newListing.address.trim()) {
      setError('Ünvan daxil edilməlidir')
      setIsSubmitting(false)
      return
    }

    // Validate coordinates are set
    if (!listingCoordinates.lat || !listingCoordinates.lng) {
      setError(t.listing.setLocationMap)
      setIsSubmitting(false)
      return
    }

    const dailyPrice = Number(newListing.price)
    const rooms = Number(newListing.rooms)
    const minGuests = Number(newListing.minGuests)
    const maxGuests = Number(newListing.maxGuests)
    const area = Number(newListing.area || 0)
    const normalizedAddress = newListing.address
    const existingListing = editingListingId ? listings.find(p => p.id === editingListingId) : null
    const listingStatus = existingListing ? existingListing.status : 'pending'

    // Use first location tag as district
    const selectedDistrict = (newListing.locationTags && newListing.locationTags.length > 0) 
      ? (newListing.locationTags[0] as District)
      : 'baku' // Default fallback

    const propertyPayload: Omit<Property, 'id' | 'createdAt' | 'updatedAt'> = {
      type: newListing.type,
      district: selectedDistrict,
      // Множители — из ядра. Они были задвоены в пяти местах и УЖЕ расходились:
      // в приложении стояло 7 и 30, и одни сутки давали разную недельную цену
      // в зависимости от площадки. Пункт 33 аудита 2026-12-24.
      price: pricesFromDaily(dailyPrice),
      rooms,
      minGuests,
      maxGuests,
      area,
      amenities: newListing.amenities,
      extraFeatures: newListing.extraFeatures,
      nearbyPlaces: newListing.nearbyPlaces,
      locationCategory: newListing.locationCategory,
      locationTags: newListing.locationTags,
      images: existingImages,
      coordinates: listingCoordinates,
      // ⚠️ Все три языка, через общую `localizedText`. Поле ввода одно, а
      // ключей в документе три; писались только два, и ключ `ru` пропадал при
      // каждой правке с сайта. Пункт 17 аудита 2026-12-24.
      title: localizedText(newListing.title),
      description: localizedText(newListing.description),
      address: localizedText(normalizedAddress),
      // ⚠️ Почта сюда НЕ ПИШЕТСЯ. `properties` читаются всеми, а клиентский
      // компонент страницы уносит всё переданное в разметку — почта всех 81
      // арендодателей выгружалась одним запросом без входа. Показывается она при
      // этом нигде: и на сайте, и в приложении видны только имя и телефон.
      // Модератор берёт её из `users/{uid}`, куда имеет право по правилам.
      // Пункт 21 аудита 2026-12-24.
      owner: {
        name: user.name,
        phone: newListing.contactPhone || user.phone
      },
      ownerId: user.id,
      listingTier: newListing.listingTier,
      status: listingStatus,
      // Paid metadata is applied only by the verified Azericard callback.
      isFeatured: false,
      isActive: true,
      city: newListing.city || 'Baku',
      views: 0,
      likes: [],
      favorites: [],
      comments: [],
      premiumExpiresAt: undefined
    }

    if (editingListingId) {
      // ⚠️ Правка опирается на ТО ЖЕ объявление, а не на то, что осталось в
      // форме. Раньше при ненайденном `existingListing` подставлялись `'active'`
      // и тариф ИЗ ФОРМЫ — то есть правка описания могла попытаться поменять
      // статус и тариф. Правила Firestore сверяют изменённые ключи и отбили бы
      // запись ЦЕЛИКОМ, а человек увидел бы «не удалось» на правке описания и
      // не понял бы, при чём тут тариф.
      //
      // Дыры в этом не было — правила держали. Была хрупкость: защита жила в
      // том, что список объявлений успел загрузиться, а не в самом коде. Пункт
      // 18 аудита 2026-12-24. Теперь при промахе по списку документ читается
      // напрямую, а если и этого не вышло — правка не отправляется вовсе.
      const source = existingListing ?? (await getPropertyById(editingListingId))
      if (!source) {
        setError(t.listing.updateFailed)
        setIsSubmitting(false)
        return
      }

      // When editing, never overwrite metadata — only update content fields
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { views, likes, favorites, comments, premiumExpiresAt, isFeatured, isActive, listingTier, status: _status, ...contentFields } = propertyPayload
      const editPayload: Partial<Property> = {
        ...contentFields,
        // ⚠️ Ключи подставляются ТОЛЬКО если они в документе есть. `status` и
        // `listingTier` в типе необязательны, а клиентский SDK на `undefined`
        // в значении падает — `ignoreUndefinedProperties` здесь не включён (в
        // отличие от серверного `firestore-rest.ts`). Нет ключа в документе —
        // не шлём его и мы: это и есть «ничего не менять».
        ...(source.status !== undefined && { status: source.status }),
        ...(source.listingTier !== undefined && { listingTier: source.listingTier }),
        isFeatured: source.isFeatured ?? isFeatured,
        isActive: source.isActive ?? true,
        ...(source.premiumExpiresAt !== undefined && { premiumExpiresAt: source.premiumExpiresAt }),
        ...(source.vipExpiresAt !== undefined && { vipExpiresAt: source.vipExpiresAt }),
      }
      const updated = await updateProperty(editingListingId, editPayload, selectedFiles)
      if (!updated) {
        setError(t.listing.updateFailed)
        setIsSubmitting(false)
        return
      }
    } else if (newListing.listingTier === 'vip' || newListing.listingTier === 'premium') {
      // Платный тариф: сохраняем как draft, затем редиректим на оплату
      const draftPayload = { ...propertyPayload, status: 'draft' as ListingStatus }
      const created = await createProperty(draftPayload, selectedFiles, {
        code: reportCode,
        tier: newListing.listingTier,
      })
      if (!created) {
        setError(withReportCode(t.listing.createdFailed, reportCode))
        setIsSubmitting(false)
        return
      }

      try {
        const fns = getFunctions(firebaseApp, 'europe-west1')
        const initiatePaymentFn = httpsCallable<
          { propertyId: string; tier: string; duration: string },
          { paymentUrl: string; params: Record<string, string> }
        >(fns, 'initiatePayment')

        const result = await initiatePaymentFn({
          propertyId: created.id,
          tier: newListing.listingTier,
          duration: newListing.tierPlanDuration || '30days',
        })

        const { paymentUrl, params } = result.data
        const form = document.createElement('form')
        form.method = 'POST'
        form.action = paymentUrl
        form.style.display = 'none'
        Object.entries(params).forEach(([key, value]) => {
          const input = document.createElement('input')
          input.type = 'hidden'
          input.name = key
          input.value = value
          form.appendChild(input)
        })
        document.body.appendChild(form)
        form.submit()
        return // Страница перейдёт на Azericard
      } catch (err) {
        logger.error('Payment initiation failed:', err)
        await deleteProperty(created.id)
        setError(isEnglish ? 'Payment initiation failed. Please try again.' : isRussian ? 'Ошибка при запуске оплаты. Попробуйте снова.' : 'Ödəniş başladılmadı. Yenidən cəhd edin.')
        setIsSubmitting(false)
        return
      }
    } else {
      const created = await createProperty(propertyPayload, selectedFiles, {
        code: reportCode,
        tier: newListing.listingTier,
      })
      if (!created) {
        setError(withReportCode(t.listing.createdFailed, reportCode))
        setIsSubmitting(false)
        return
      }
    }

    setShowAddSuccess(true)
    setTimeout(() => {
      setShowAddSuccess(false)
      resetListingForm()
      onSaved()
    }, 1500)

    setIsSubmitting(false)
  }


  const handleEditListing = (property: Property) => {
    if (!user) return
    setEditingListingId(property.id)
    setError('')
    setShowAddSuccess(false)
    setSelectedFiles([])
    setExistingImages(property.images || [])

    setNewListing({
      title: property.title.az || property.title.en,
      description: property.description.az || property.description.en,
      listingTier: property.listingTier || 'standard',
      tierPlanDuration: property.tierPlanDuration || '30days',
      type: property.type,
      district: property.district,
      address: property.address.az || property.address.en,
      price: String(property.price.daily || ''),
      rooms: String(property.rooms || ''),
      minGuests: String(property.minGuests || ''),
      maxGuests: String(property.maxGuests || ''),
      area: String(property.area || ''),
      amenities: property.amenities || [],
      extraFeatures: property.extraFeatures || [],
      nearbyPlaces: property.nearbyPlaces || [],
      locationCategory: property.locationCategory || 'rayon',
      locationTags: property.locationTags || [],
      city: property.city || 'Baku',
      contactPhone: property.owner.phone || user.phone
    })

    setListingCoordinates(property.coordinates || DEFAULT_COORDINATES)

    onEditStarted()
  }

  return {
    editListing: handleEditListing,
    reset: resetListingForm,
    editorProps: {
      editingListingId,
      newListing,
      setNewListing,
      error,
      showAddSuccess,
      onSubmit: handleAddListing,
      selectedFiles,
      setSelectedFiles,
      existingImages,
      setExistingImages,
      selectedFilePreviews,
      listingCoordinates,
      setListingCoordinates,
      isSearchingLocation,
      locationSearchError,
      onSearchLocation: handleSearchLocation,
      onGeocodeCity: geocodeCity,
      onDeletePhoto: handleDeletePhoto,
      onMovePhotoUp: handleMovePhotoUp,
      onMovePhotoDown: handleMovePhotoDown,
      onMoveExistingUp: handleMoveExistingUp,
      onMoveExistingDown: handleMoveExistingDown,
      isSubmitting
    }
  }
}
