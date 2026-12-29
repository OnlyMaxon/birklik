'use client'

import React from 'react'
import dynamic from 'next/dynamic'
import { useParams, useNavigate } from '@/lib/navigation'
import { useAuth, useLanguage } from '@/components/providers'
import {CityLocationPicker, FormPageSkeleton, InlineSpinner} from '@/components'
import { propertyTypes, amenitiesList, moreFilterOptions, nearFilterOptions } from '@birklik/core/data'
import { pricesFromDaily, resolveCityQuery } from '@birklik/core/data'
import { localizedText } from '@birklik/core/utils/localized'
import { Language, PropertyType, District, Amenity, Property, ListingTier, LocationCategory, ListingStatus } from '@birklik/core/types'
import { getPropertyById, updateProperty } from '@/services'
import { IMAGE_INPUT_ACCEPT } from '@/services/file-validation'
import {pickLocalized} from '@birklik/core/utils/localized'

const DEFAULT_COORDINATES = {lat: 40.4093, lng: 49.8671}
const LocationMap = dynamic(
  () => import('@/app/dashboard/components/location-map').then(module => module.LocationMap),
  {ssr: false, loading: () => <div className="listing-location-map" aria-busy="true" />}
)

const quickMorePopular = ['sauna', 'gazebo', 'kidsZone', 'garage']
const quickNearPopular = ['beach', 'sea', 'forest', 'park']

function isoToLocalDate(iso: string): string {
  const d = new Date(iso)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export const ModeratorPropertyEditor: React.FC = () => {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { language, t } = useLanguage()
  // Нужен только ради автора правки в журнале изменений тарифа.
  const { firebaseUser } = useAuth()

  const [property, setProperty] = React.useState<Property | null>(null)
  const [isLoading, setIsLoading] = React.useState(true)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [error, setError] = React.useState('')
  const [success, setSuccess] = React.useState(false)

  const [form, setForm] = React.useState({
    title: '',
    description: '',
    type: '' as PropertyType | '',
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
    contactPhone: '',
    status: 'pending' as ListingStatus,
    isActive: true,
    listingTier: 'standard' as ListingTier,
    tierPlanDuration: '30days' as '14days' | '30days',
    premiumExpiresAt: '',
    vipExpiresAt: '',
  })

  const [coords, setCoords] = React.useState(DEFAULT_COORDINATES)
  const [existingImages, setExistingImages] = React.useState<string[]>([])
  const [newFiles, setNewFiles] = React.useState<File[]>([])
  const [newFilePreviews, setNewFilePreviews] = React.useState<{ name: string; url: string }[]>([])
  const [removedImages, setRemovedImages] = React.useState<string[]>([])
  // Сколько снимков не удалось убрать из хранилища. Раньше отказ уходил только
  // в журнал, и модератор видел «сохранено», когда файл чужого объявления
  // оставался лежать открытым по прямой ссылке.
  const [imageCleanupFailed, setImageCleanupFailed] = React.useState(0)
  const [isSearchingLocation, setIsSearchingLocation] = React.useState(false)
  const [locationSearchError, setLocationSearchError] = React.useState('')

  React.useEffect(() => {
    if (!id) return
    const load = async () => {
      setIsLoading(true)
      const prop = await getPropertyById(id)
      if (!prop) {
        setError('Property not found')
        setIsLoading(false)
        return
      }
      setProperty(prop)
      setForm({
        title: prop.title.az || prop.title.en || '',
        description: prop.description.az || prop.description.en || '',
        type: prop.type,
        address: prop.address.az || prop.address.en || '',
        price: String(prop.price.daily || ''),
        rooms: String(prop.rooms || ''),
        minGuests: String(prop.minGuests || ''),
        maxGuests: String(prop.maxGuests || ''),
        area: String(prop.area || ''),
        amenities: prop.amenities || [],
        extraFeatures: prop.extraFeatures || [],
        nearbyPlaces: prop.nearbyPlaces || [],
        locationCategory: prop.locationCategory || 'rayon',
        locationTags: prop.locationTags || [],
        city: prop.city || 'Baku',
        contactPhone: prop.owner.phone || '',
        status: prop.status || 'pending',
        isActive: prop.isActive !== false,
        listingTier: prop.listingTier || 'standard',
        tierPlanDuration: prop.tierPlanDuration || '30days',
        premiumExpiresAt: prop.premiumExpiresAt ? isoToLocalDate(prop.premiumExpiresAt) : '',
        vipExpiresAt: prop.vipExpiresAt ? isoToLocalDate(prop.vipExpiresAt) : '',
      })
      setCoords(prop.coordinates || DEFAULT_COORDINATES)
      setExistingImages(prop.images || [])
      setIsLoading(false)
    }
    load()
  }, [id])

  React.useEffect(() => {
    return () => {
      newFilePreviews.forEach(p => URL.revokeObjectURL(p.url))
    }
  }, [newFilePreviews])

  const isEnglish = language === 'en'
  const isRussian = language === 'ru'

  // ⚠️ Правило «каким языком показать» — из ядра. Оно было написано здесь и ещё
  // в одиннадцати местах, причём в приложении копии расходились между собой:
  // объявление с пустым `az` и заполненным `en` на сайте показывало английский,
  // а в приложении — пустую строку. Пункт 34 аудита 2026-12-24.
  const getLocalizedText = (text: Partial<Record<Language, string>>) =>
    pickLocalized(text, language)

  const getLocalizedOptionLabel = React.useCallback(
    (option: { key: string } | string): string => {
      const key = typeof option === 'string' ? option : option.key
      return (t as any)?.moreFeatures?.[key] || (t as any)?.near?.[key] || key
    },
    [t]
  )

  const sortByOptionLabel = React.useCallback(
    (a: { key: string } | string, b: { key: string } | string) => {
      return getLocalizedOptionLabel(a).localeCompare(getLocalizedOptionLabel(b))
    },
    [getLocalizedOptionLabel, language] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const sortedMoreOptions = React.useMemo(() => [...moreFilterOptions].sort(sortByOptionLabel), [sortByOptionLabel])
  const sortedNearOptions = React.useMemo(() => [...nearFilterOptions].sort(sortByOptionLabel), [sortByOptionLabel])
  const selectableAmenities = React.useMemo(() => amenitiesList.filter(a => a !== 'beach'), [])
  const popularMoreOptions = sortedMoreOptions.filter(o => quickMorePopular.includes(o.key))
  const popularNearOptions = sortedNearOptions.filter(o => quickNearPopular.includes(o.key))

  const geocodeCity = async (cityName: string) => {
    if (!cityName) return
    try {
      const resolvedQuery = resolveCityQuery(cityName)
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=az&q=${encodeURIComponent(resolvedQuery)}`
      const res = await fetch(url, { headers: { 'Accept-Language': 'az' } })
      if (!res.ok) return
      const results = await res.json() as { lat: string; lon: string }[]
      if (!results.length) return
      const lat = Number(results[0].lat)
      const lng = Number(results[0].lon)
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        setCoords({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) })
      }
    } catch { /* ignore */ }
  }

  const handleRenewTier = (days: number) => {
    const field = form.listingTier === 'vip' ? 'vipExpiresAt' : 'premiumExpiresAt'
    const today = new Date()
    const newDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days)
    const y = newDate.getFullYear()
    const m = String(newDate.getMonth() + 1).padStart(2, '0')
    const d = String(newDate.getDate()).padStart(2, '0')
    setForm(prev => ({ ...prev, [field]: `${y}-${m}-${d}`, status: 'active' }))
  }

  const handleSearchLocation = async () => {
    const query = form.address.trim()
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
        headers: { 'Accept-Language': language === 'en' ? 'en' : language === 'ru' ? 'ru' : 'az' }
      })
      if (!response.ok) throw new Error('Geocoding request failed')
      const results = await response.json() as { lat: string; lon: string }[]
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
      setCoords({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) })
    } catch {
      setLocationSearchError(t.dashboard.locationSearchFailed)
    } finally {
      setIsSearchingLocation(false)
    }
  }

  const handleNewFilesAdd = (files: FileList | null) => {
    if (!files) return
    const fileArr = Array.from(files)
    const previews = fileArr.map(f => ({ name: f.name, url: URL.createObjectURL(f) }))
    setNewFiles(prev => [...prev, ...fileArr])
    setNewFilePreviews(prev => [...prev, ...previews])
  }

  const handleRemoveNewFile = (index: number) => {
    URL.revokeObjectURL(newFilePreviews[index].url)
    setNewFiles(prev => prev.filter((_, i) => i !== index))
    setNewFilePreviews(prev => prev.filter((_, i) => i !== index))
  }

  const handleRemoveExisting = (index: number) => {
    const url = existingImages[index]
    setRemovedImages(prev => [...prev, url])
    setExistingImages(prev => prev.filter((_, i) => i !== index))
  }

  const handleRestoreImage = (index: number) => {
    const url = removedImages[index]
    setExistingImages(prev => [...prev, url])
    setRemovedImages(prev => prev.filter((_, i) => i !== index))
  }

  /**
   * Перестановка снимка на один шаг.
   *
   * Порядок — это не украшение: первый снимок идёт обложкой в выдачу, в карточку
   * и в приложение. Своё объявление владелец переставляет в `listing-editor`, а
   * здесь, в правке модератора, такой возможности не было вовсе: одобренному
   * объявлению обложку сменить было нельзя, только удалить снимок и залить
   * заново — причём залитый встал бы в конец.
   */
  const swapAt = <T,>(list: T[], from: number, to: number): T[] => {
    if (to < 0 || to >= list.length) return list
    const next = [...list]
    next[from] = list[to]
    next[to] = list[from]
    return next
  }

  const moveExisting = (index: number, shift: -1 | 1) => {
    setExistingImages(prev => swapAt(prev, index, index + shift))
  }

  /**
   * ⚠️ Новые снимки живут ДВУМЯ связанными списками — файлы и их превью, — и
   * переставлять надо оба. Сдвинешь один: под снимком окажется чужое имя, а в
   * хранилище уедет не тот файл.
   */
  const moveNewFile = (index: number, shift: -1 | 1) => {
    setNewFiles(prev => swapAt(prev, index, index + shift))
    setNewFilePreviews(prev => swapAt(prev, index, index + shift))
  }

  const toggleAmenity = (amenity: Amenity) => {
    setForm(prev => ({
      ...prev,
      amenities: prev.amenities.includes(amenity)
        ? prev.amenities.filter(a => a !== amenity)
        : [...prev.amenities, amenity]
    }))
  }

  const toggleStringField = (field: 'extraFeatures' | 'nearbyPlaces', value: string) => {
    setForm(prev => ({
      ...prev,
      [field]: prev[field].includes(value)
        ? prev[field].filter(v => v !== value)
        : [...prev[field], value]
    }))
  }

  const clearField = (field: 'extraFeatures' | 'nearbyPlaces') => {
    setForm(prev => ({ ...prev, [field]: [] }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!id || !property) return

    setIsSubmitting(true)
    setError('')

    if (!form.title.trim()) { setError(t.listing.createTitle); setIsSubmitting(false); return }
    if (!form.type) { setError(t.listing.selectType); setIsSubmitting(false); return }
    if (!form.city) { setError(t.listing.selectCity); setIsSubmitting(false); return }
    if (!form.price || Number(form.price) <= 0) { setError(t.listing.enterPrice); setIsSubmitting(false); return }
    if (!form.rooms || Number(form.rooms) <= 0) { setError(t.listing.enterRooms); setIsSubmitting(false); return }
    if (!form.address.trim()) {
      setError(isEnglish ? 'Address is required' : isRussian ? 'Введите адрес' : 'Ünvan daxil edilməlidir')
      setIsSubmitting(false)
      return
    }
    // Платный тариф без даты — сломанная запись: значок и место наверху требуют
    // непросроченной даты, поэтому такое объявление платит, но не получает
    // ничего. Одно такое в базе уже есть, больше заводить не даём.
    if (
      (form.listingTier === 'premium' && !form.premiumExpiresAt) ||
      (form.listingTier === 'vip' && !form.vipExpiresAt)
    ) {
      setError(isEnglish
        ? 'Set an expiry date for the paid tier'
        : isRussian
          ? 'Укажите дату окончания платного тарифа'
          : 'Ödənişli paket üçün bitmə tarixi seçin')
      setIsSubmitting(false)
      return
    }

    const daily = Number(form.price)
    const selectedDistrict = (form.locationTags.length > 0 ? form.locationTags[0] : 'baku') as District

    const updates: Partial<Property> = {
      // ⚠️ Все три языка, через общую `localizedText`. Здесь писались только
      // `az` и `en`, а `updateDoc` заменяет вложенную карту ЦЕЛИКОМ — значит
      // правка модератором с сайта убирала из документа ключ `ru`, который
      // туда положила правка с телефона. Пункт 17 аудита 2026-12-24.
      title: localizedText(form.title),
      description: localizedText(form.description),
      type: form.type as PropertyType,
      district: selectedDistrict,
      address: localizedText(form.address),
      // Множители — из ядра, пункт 33 аудита 2026-12-24.
      price: pricesFromDaily(daily),
      rooms: Number(form.rooms),
      minGuests: Number(form.minGuests) || 1,
      maxGuests: Number(form.maxGuests) || 2,
      area: Number(form.area) || 0,
      amenities: form.amenities,
      extraFeatures: form.extraFeatures,
      nearbyPlaces: form.nearbyPlaces,
      locationCategory: form.locationCategory,
      locationTags: form.locationTags,
      city: form.city,
      coordinates: coords,
      // Почта в объявление не пишется — см. пункт 21 аудита 2026-12-24 и шапку
      // `withoutOwnerEmail` в `src/app/property/[id]/queries.ts`.
      owner: { name: property.owner.name, phone: form.contactPhone },
      status: form.status,
      isActive: form.isActive,
      // Кто правит. Нужно журналу изменений тарифа: триггер на сервере видит,
      // что ступень или дата поменялись, но вошедшего у него нет — автор
      // приходит только отсюда. Записывается на каждой правке модератора, даже
      // когда тариф не менялся: лишнее поле дешевле забытого.
      updatedBy: firebaseUser?.uid ?? '',
      listingTier: form.listingTier,
      tierPlanDuration: form.tierPlanDuration,
      isFeatured: form.listingTier === 'premium',
      images: existingImages,
    }

    // Дата действующего тарифа записывается, дата прежнего — стирается.
    // Раньше поле только записывалось и никогда не очищалось: объявление,
    // переведённое с Premium на бесплатный, уносило дату с собой и продолжало
    // показывать значок Premium, потому что карточка смотрела именно на дату.
    const expiryFromForm = (value: string): string => {
      if (!value) return ''
      const [ey, em, ed] = value.split('-').map(Number)
      return new Date(ey, em - 1, ed, 23, 59, 59).toISOString()
    }
    updates.premiumExpiresAt = form.listingTier === 'premium' ? expiryFromForm(form.premiumExpiresAt) : ''
    updates.vipExpiresAt = form.listingTier === 'vip' ? expiryFromForm(form.vipExpiresAt) : ''

    // updateProperty removes discarded images only after the Firestore update
    // succeeds, so a failed save cannot leave the listing with broken URLs.
    let cleanupFailed = 0
    const ok = await updateProperty(
      id,
      updates,
      newFiles.length > 0 ? newFiles : undefined,
      cleanup => {
        cleanupFailed = cleanup.failed.length
        setImageCleanupFailed(cleanupFailed)
      }
    )
    if (!ok) {
      setError(t.listing.updateFailed)
      setIsSubmitting(false)
      return
    }

    setSuccess(true)
    // Объявление сохранено, но часть файлов осталась в хранилище — задерживаемся
    // на странице, чтобы предупреждение успели прочитать.
    setTimeout(() => navigate('/dashboard/review?tab=allListings'), cleanupFailed > 0 ? 6000 : 1200)
  }

  if (isLoading) return <FormPageSkeleton />

  if (!property) {
    return (
      <>
        <div style={{ padding: '4rem 2rem', textAlign: 'center' }}>
          <p>{error || (isEnglish ? 'Property not found' : isRussian ? 'Объявление не найдено' : 'Elan tapılmadı')}</p>
          <button className="btn btn-ghost" onClick={() => navigate('/dashboard/review?tab=allListings')}>
            ← {isEnglish ? 'All Listings' : isRussian ? 'Все объявления' : 'Bütün Elanlar'}
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <section className="mpe-page">
        <div className="container">
          <div className="mpe-header">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => navigate('/dashboard/review?tab=allListings')}
            >
              ← {isEnglish ? 'All Listings' : isRussian ? 'Все объявления' : 'Bütün Elanlar'}
            </button>
            <h1 className="mpe-title">
              {isEnglish ? 'Edit Listing' : isRussian ? 'Редактировать объявление' : 'Elanı Redaktə Et'}
            </h1>
            <p className="mpe-subtitle">{getLocalizedText(property.title)}</p>
          </div>

          {success ? (
            <div className="mpe-success">
              <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                <polyline points="22 4 12 14.01 9 11.01"/>
              </svg>
              <p>{isEnglish ? 'Listing updated successfully' : isRussian ? 'Объявление успешно обновлено' : 'Elan uğurla yeniləndi'}</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="add-listing-form mpe-form">

              {/* Property Info Bar */}
              <div className="mpe-info-bar">
                <div className="mpe-info-item">
                  <span className="mpe-info-label">ID</span>
                  <span className="mpe-info-value mpe-info-mono">{property.id.slice(0, 12)}…</span>
                </div>
                <div className="mpe-info-item">
                  <span className="mpe-info-label">{isEnglish ? 'Owner' : isRussian ? 'Владелец' : 'Sahib'}</span>
                  <span className="mpe-info-value">{property.owner.name || '—'}</span>
                </div>
                <div className="mpe-info-item">
                  <span className="mpe-info-label">{isEnglish ? 'Status' : isRussian ? 'Статус' : 'Status'}</span>
                  <span className={`mpe-badge mpe-badge--${property.status || 'draft'}`}>
                    {property.status === 'active' ? (isEnglish ? 'Active' : isRussian ? 'Активно' : 'Aktiv')
                      : property.status === 'pending' ? (isEnglish ? 'Pending' : isRussian ? 'Модерация' : 'Gözləyir')
                      : property.status === 'inactive' ? (isEnglish ? 'Hidden' : isRussian ? 'Скрыто' : 'Gizli')
                      : (isEnglish ? 'Draft' : isRussian ? 'Черновик' : 'Qaralama')}
                  </span>
                </div>
                <div className="mpe-info-item">
                  <span className="mpe-info-label">{isEnglish ? 'Tier' : isRussian ? 'Тариф' : 'Paket'}</span>
                  <span className={`mpe-badge mpe-badge--tier-${property.listingTier || 'standard'}`}>
                    {property.listingTier === 'vip' ? '👑 VIP'
                      : property.listingTier === 'premium' ? '⭐ Premium'
                      : (isEnglish ? 'Standard' : isRussian ? 'Стандарт' : 'Standart')}
                  </span>
                </div>
                {(property.vipExpiresAt || property.premiumExpiresAt) && (() => {
                  const exp = property.listingTier === 'vip' ? property.vipExpiresAt : property.premiumExpiresAt
                  const expired = exp ? new Date(exp) < new Date() : false
                  return (
                    <div className="mpe-info-item">
                      <span className="mpe-info-label">{isEnglish ? 'Expires' : isRussian ? 'Истекает' : 'Bitir'}</span>
                      <span className={`mpe-badge ${expired ? 'mpe-badge--expired' : 'mpe-badge--expiry-ok'}`}>
                        {exp ? new Date(exp).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-Latn-AZ') : '—'}
                        {expired ? (isEnglish ? ' ✗' : ' ✗') : ' ✓'}
                      </span>
                    </div>
                  )
                })()}
                <div className="mpe-info-item">
                  <span className="mpe-info-label">{isEnglish ? 'Created' : isRussian ? 'Создано' : 'Yaradıldı'}</span>
                  <span className="mpe-info-value">
                    {property.createdAt ? new Date(property.createdAt).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-Latn-AZ') : '—'}
                  </span>
                </div>
              </div>

              {/* Moderation Controls */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--accent">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Moderation Controls' : isRussian ? 'Управление модерацией' : 'Moderasiya idarəetməsi'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group">
                      <label>{isEnglish ? 'Status' : isRussian ? 'Статус' : 'Status'}</label>
                      <select
                        value={form.status}
                        onChange={e => setForm(prev => ({ ...prev, status: e.target.value as 'active' | 'pending' | 'inactive' }))}
                      >
                        <option value="pending">{isEnglish ? 'Pending (moderation)' : isRussian ? 'На проверке' : 'Gözləmədə'}</option>
                        <option value="active">{isEnglish ? 'Active (approved)' : isRussian ? 'Активен (одобрен)' : 'Aktiv (təsdiqləndi)'}</option>
                        <option value="inactive">{isEnglish ? 'Inactive (hidden)' : isRussian ? 'Неактивен (скрыт)' : 'Deaktiv (gizli)'}</option>
                        <option value="draft">{isEnglish ? 'Draft' : isRussian ? 'Черновик' : 'Qaralama'}</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label>{isEnglish ? 'Visibility' : isRussian ? 'Видимость' : 'Görünürlük'}</label>
                      <select
                        value={form.isActive ? 'active' : 'archived'}
                        onChange={e => setForm(prev => ({ ...prev, isActive: e.target.value === 'active' }))}
                      >
                        <option value="active">{isEnglish ? 'Published' : isRussian ? 'Опубликовано' : 'Dərc olunub'}</option>
                        <option value="archived">{isEnglish ? 'Archived (hidden)' : isRussian ? 'Архивировано (скрыто)' : 'Arxiv (gizli)'}</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label>{isEnglish ? 'Listing Tier' : isRussian ? 'Тариф' : 'Paket'}</label>
                      <select
                        value={form.listingTier}
                        onChange={e => setForm(prev => ({ ...prev, listingTier: e.target.value as ListingTier }))}
                      >
                        <option value="standard">{t.pricing.standard}</option>
                        <option value="vip">{t.pricing.vip}</option>
                        <option value="premium">{t.pricing.premium}</option>
                      </select>
                    </div>
                  </div>
                  {(form.listingTier === 'premium' || form.listingTier === 'vip') && (
                    <div className="tier-renewal-block">
                      <label className="tier-renewal-label">
                        {form.listingTier === 'premium'
                          ? (isEnglish ? 'Premium Expires' : isRussian ? 'Истечение премиума' : 'Premium bitmə tarixi')
                          : (isEnglish ? 'VIP Expires' : isRussian ? 'Истечение VIP' : 'VIP bitmə tarixi')}
                      </label>
                      <div className="tier-renewal-row">
                        <input
                          type="date"
                          className="tier-date-input"
                          value={form.listingTier === 'vip' ? form.vipExpiresAt : form.premiumExpiresAt}
                          onChange={e => {
                            const field = form.listingTier === 'vip' ? 'vipExpiresAt' : 'premiumExpiresAt'
                            setForm(prev => ({ ...prev, [field]: e.target.value }))
                          }}
                        />
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => handleRenewTier(14)}>
                          +14 {isEnglish ? 'days' : isRussian ? 'дней' : 'gün'}
                        </button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => handleRenewTier(30)}>
                          +30 {isEnglish ? 'days' : isRussian ? 'дней' : 'gün'}
                        </button>
                      </div>
                      <p className="tier-renewal-hint">
                        {isEnglish
                          ? '* Renew buttons count from today and auto-set status to Active'
                          : isRussian
                          ? '* Кнопки считают от сегодня и автоматически ставят статус «Активен»'
                          : '* Düymələr bu gündən hesablanır və statusu «Aktiv» edir'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Contact Details */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--blue">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.62 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 9.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Contact Details' : isRussian ? 'Контактные данные' : 'Əlaqə məlumatları'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group">
                      <label>Telefon *</label>
                      <input
                        type="tel"
                        value={form.contactPhone}
                        onChange={e => setForm(prev => ({ ...prev, contactPhone: e.target.value }))}
                        placeholder="+994 XX XXX XX XX"
                        required
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Listing Info */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
                      <polyline points="9 22 9 12 15 12 15 22"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Listing Info' : isRussian ? 'Информация об объявлении' : 'Elan məlumatları'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group full-width">
                      <label>{t.form.title} *</label>
                      <input
                        type="text"
                        value={form.title}
                        onChange={e => setForm(prev => ({ ...prev, title: e.target.value }))}
                        required
                      />
                    </div>
                    <div className="form-group">
                      <label>{t.search.propertyType} *</label>
                      <select
                        value={form.type}
                        onChange={e => setForm(prev => ({ ...prev, type: e.target.value as PropertyType }))}
                        required
                      >
                        <option value="">{t.form.selectType}</option>
                        {propertyTypes.map(type => (
                          <option key={type} value={type}>{t.propertyTypes[type]}</option>
                        ))}
                      </select>
                    </div>
                    <CityLocationPicker
                      city={form.city}
                      locationTags={form.locationTags}
                      locationCategory={form.locationCategory}
                      onCityChange={city => { setForm(prev => ({ ...prev, city, locationTags: [] })); if (city) geocodeCity(city) }}
                      onLocationTagsChange={tags => setForm(prev => ({ ...prev, locationTags: tags }))}
                      onLocationCategoryChange={category => setForm(prev => ({ ...prev, locationCategory: category }))}
                    />
                  </div>
                </div>
              </div>

              {/* Address & Map */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--purple">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
                      <circle cx="12" cy="10" r="3"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Address & Map' : isRussian ? 'Адрес и карта' : 'Ünvan və xəritə'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group full-width">
                      <label>{t.form.address} *</label>
                      <div className="location-search-row">
                        <input
                          type="text"
                          value={form.address}
                          onChange={e => setForm(prev => ({ ...prev, address: e.target.value }))}
                          placeholder={t.dashboard.searchAddressPlaceholder}
                          required
                        />
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={handleSearchLocation}
                          disabled={isSearchingLocation}
                          aria-busy={isSearchingLocation}
                        >
                          {isSearchingLocation && <InlineSpinner label={t.messages.loading} />}
                          {isSearchingLocation ? t.messages.loading : t.buttons.findOnMap}
                        </button>
                      </div>
                      {locationSearchError && <p className="location-search-error">{locationSearchError}</p>}
                      <p className="location-hint">Xəritədə klik edin və ya ünvanla axtarın.</p>
                      <div className="listing-location-picker">
                        <LocationMap
                          coordinates={coords}
                          onChange={setCoords}
                          onAddressReverse={address => setForm(prev => ({ ...prev, address }))}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setCoords(DEFAULT_COORDINATES)}
                      >
                        Koordinatı sıfırla (Bakı mərkəzi)
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Details */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--amber">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
                      <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Details' : isRussian ? 'Детали' : 'Detallar'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group">
                      <label>{t.form.price} (AZN) *</label>
                      <input
                        type="number"
                        value={form.price}
                        onChange={e => setForm(prev => ({ ...prev, price: e.target.value }))}
                        required
                        min="0"
                      />
                    </div>
                    <div className="form-group">
                      <label>{t.form.rooms} *</label>
                      <input
                        type="number"
                        value={form.rooms}
                        onChange={e => setForm(prev => ({ ...prev, rooms: e.target.value }))}
                        required
                        min="1"
                      />
                    </div>
                    <div className="form-group">
                      <label>{t.form.minGuests} *</label>
                      <select
                        value={form.minGuests}
                        onChange={e => setForm(prev => ({ ...prev, minGuests: e.target.value }))}
                        required
                      >
                        <option value="">Select min</option>
                        {[1,2,3,4,5,6,7,8,9,10].map(n => (
                          <option key={n} value={String(n)}>{n}</option>
                        ))}
                      </select>
                    </div>
                    <div className="form-group">
                      <label>{t.form.maxGuests} *</label>
                      <select
                        value={form.maxGuests}
                        onChange={e => setForm(prev => ({ ...prev, maxGuests: e.target.value }))}
                        required
                      >
                        <option value="">Select max</option>
                        {[2,3,4,5,6,7,8,9].map(n => (
                          <option key={n} value={String(n)}>{n}</option>
                        ))}
                        <option value="10">10+</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label>{t.form.area}</label>
                      <input
                        type="number"
                        value={form.area}
                        onChange={e => setForm(prev => ({ ...prev, area: e.target.value }))}
                        min="0"
                      />
                    </div>
                    <div className="form-group">
                      <label>{t.search.pool}</label>
                      <select
                        value={form.amenities.includes('pool') ? 'yes' : 'no'}
                        onChange={e => {
                          const hasPool = e.target.value === 'yes'
                          setForm(prev => ({
                            ...prev,
                            amenities: hasPool
                              ? prev.amenities.includes('pool') ? prev.amenities : [...prev.amenities, 'pool' as Amenity]
                              : prev.amenities.filter(a => a !== 'pool')
                          }))
                        }}
                      >
                        <option value="yes">{t.search.yes}</option>
                        <option value="no">{t.search.no}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Description */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--blue">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                      <polyline points="14 2 14 8 20 8"/>
                      <line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>
                      <polyline points="10 9 9 9 8 9"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Description' : isRussian ? 'Описание' : 'Təsvir'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="form-grid">
                    <div className="form-group full-width">
                      <label>{t.form.description}</label>
                      <textarea
                        value={form.description}
                        onChange={e => setForm(prev => ({ ...prev, description: e.target.value }))}
                        rows={4}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Amenities */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="9 11 12 14 22 4"/>
                      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
                    </svg>
                  </div>
                  <div className="form-section-title">
                    {isEnglish ? 'Amenities' : isRussian ? 'Удобства' : 'Şərait'}
                  </div>
                </div>
                <div className="form-section-body">
                  <div className="amenities-checkboxes">
                    {selectableAmenities.map(amenity => (
                      <label key={amenity} className="checkbox-label">
                        <input
                          type="checkbox"
                          checked={form.amenities.includes(amenity)}
                          onChange={() => toggleAmenity(amenity)}
                        />
                        <span>{t?.amenities?.[amenity] || amenity}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* More Features */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--purple">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>
                    </svg>
                  </div>
                  <div className="form-section-header-text">
                    <div className="form-section-title">
                      {isEnglish ? 'More Features' : isRussian ? 'Дополнительно' : 'Əlavə xüsusiyyətlər'}
                      {form.extraFeatures.length > 0 && (
                        <span className="form-section-count">{form.extraFeatures.length}</span>
                      )}
                    </div>
                  </div>
                  {form.extraFeatures.length > 0 && (
                    <button type="button" className="dashboard-section-clear" onClick={() => clearField('extraFeatures')}>
                      {isEnglish ? 'Clear' : isRussian ? 'Очистить' : 'Təmizlə'}
                    </button>
                  )}
                </div>
                <div className="form-section-body">
                  <div className="dashboard-quick-chip-row">
                    {popularMoreOptions.map(option => (
                      <button
                        type="button"
                        key={option.key}
                        className={`dashboard-quick-chip ${form.extraFeatures.includes(option.key) ? 'active' : ''}`}
                        onClick={() => toggleStringField('extraFeatures', option.key)}
                      >
                        {getLocalizedOptionLabel(option)}
                      </button>
                    ))}
                  </div>
                  <div className="advanced-checkboxes">
                    {sortedMoreOptions.map(option => (
                      <label key={option.key} className="checkbox-label advanced-checkbox-label">
                        <input
                          type="checkbox"
                          checked={form.extraFeatures.includes(option.key)}
                          onChange={() => toggleStringField('extraFeatures', option.key)}
                        />
                        <span>{getLocalizedOptionLabel(option)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Nearby Places */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--amber">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/>
                    </svg>
                  </div>
                  <div className="form-section-header-text">
                    <div className="form-section-title">
                      {isEnglish ? 'Nearby Places' : isRussian ? 'Рядом' : 'Yaxın yerlər'}
                      {form.nearbyPlaces.length > 0 && (
                        <span className="form-section-count">{form.nearbyPlaces.length}</span>
                      )}
                    </div>
                  </div>
                  {form.nearbyPlaces.length > 0 && (
                    <button type="button" className="dashboard-section-clear" onClick={() => clearField('nearbyPlaces')}>
                      {isEnglish ? 'Clear' : isRussian ? 'Очистить' : 'Təmizlə'}
                    </button>
                  )}
                </div>
                <div className="form-section-body">
                  <div className="dashboard-quick-chip-row">
                    {popularNearOptions.map(option => (
                      <button
                        type="button"
                        key={option.key}
                        className={`dashboard-quick-chip ${form.nearbyPlaces.includes(option.key) ? 'active' : ''}`}
                        onClick={() => toggleStringField('nearbyPlaces', option.key)}
                      >
                        {getLocalizedOptionLabel(option)}
                      </button>
                    ))}
                  </div>
                  <div className="advanced-checkboxes near-checkboxes">
                    {sortedNearOptions.map(option => (
                      <label key={option.key} className="checkbox-label advanced-checkbox-label">
                        <input
                          type="checkbox"
                          checked={form.nearbyPlaces.includes(option.key)}
                          onChange={() => toggleStringField('nearbyPlaces', option.key)}
                        />
                        <span>{getLocalizedOptionLabel(option)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Photos */}
              <div className="form-section">
                <div className="form-section-header">
                  <div className="form-section-icon form-section-icon--rose">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                      <circle cx="8.5" cy="8.5" r="1.5"/>
                      <polyline points="21 15 16 10 5 21"/>
                    </svg>
                  </div>
                  <div className="form-section-header-text">
                    <div className="form-section-title">{t.form.photos}</div>
                    <div className="form-section-subtitle">
                      {existingImages.length + newFiles.length}{' '}
                      {isEnglish ? 'photo(s)' : isRussian ? 'фото' : 'şəkil'}
                    </div>
                  </div>
                </div>
                <div className="form-section-body">
                  {removedImages.length > 0 && (
                    <div className="mpe-removed-photos">
                      <p className="mpe-removed-label">
                        {removedImages.length} {isEnglish ? 'photo(s) will be deleted on save' : isRussian ? `фото будет удалено при сохранении` : `şəkil saxlananda silinəcək`}
                      </p>
                      <div className="upload-preview-grid">
                        {removedImages.map((url, index) => (
                          <div key={url} className="upload-preview-item mpe-removed-item">
                            <div className="preview-photo-wrapper">
                              <img src={url} alt="" />
                              <div className="preview-controls">
                                <button
                                  type="button"
                                  onClick={() => handleRestoreImage(index)}
                                  className="control-btn"
                                  title={isEnglish ? 'Restore' : isRussian ? 'Восстановить' : 'Bərpa et'}
                                >
                                  ↩
                                </button>
                              </div>
                            </div>
                            <span className="filename mpe-removed-filename">
                              {isEnglish ? 'Will delete' : isRussian ? 'Будет удалено' : 'Silinəcək'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {existingImages.length > 0 && (
                    <div className="upload-preview-grid" style={{ marginBottom: '1rem' }}>
                      {existingImages.map((url, index) => (
                        <div key={url} className="upload-preview-item">
                          <div className="preview-photo-wrapper">
                            <img src={url} alt={`Photo ${index + 1}`} />
                            <div className="preview-controls">
                              {index > 0 && (
                                <button
                                  type="button"
                                  onClick={() => moveExisting(index, -1)}
                                  className="control-btn move-up-btn"
                                  title={t.buttons.moveUp}
                                  aria-label={t.buttons.moveUp}
                                >
                                  ↑
                                </button>
                              )}
                              {index < existingImages.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() => moveExisting(index, 1)}
                                  className="control-btn move-down-btn"
                                  title={t.buttons.moveDown}
                                  aria-label={t.buttons.moveDown}
                                >
                                  ↓
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemoveExisting(index)}
                                className="control-btn delete-btn"
                                title={t.buttons.delete}
                                aria-label={t.buttons.delete}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                          <span className="filename">
                            {index === 0
                              ? (isEnglish ? 'Cover' : isRussian ? 'Обложка' : 'Örtük')
                              : `#${index + 1}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="file-upload">
                    <input
                      type="file"
                      multiple
                      accept={IMAGE_INPUT_ACCEPT}
                      onChange={e => handleNewFilesAdd(e.target.files)}
                    />
                    {newFiles.length > 0 && (
                      <p>
                        {newFiles.length}{' '}
                        {isEnglish ? 'new file(s) selected' : isRussian ? 'новых файл(ов) выбрано' : 'yeni fayl seçildi'}
                      </p>
                    )}
                  </div>
                  {newFilePreviews.length > 0 && (
                    <div className="upload-preview-grid">
                      {newFilePreviews.map((preview, index) => (
                        <div key={preview.url} className="upload-preview-item">
                          <div className="preview-photo-wrapper">
                            <img src={preview.url} alt={preview.name} />
                            <div className="preview-controls">
                              {index > 0 && (
                                <button
                                  type="button"
                                  onClick={() => moveNewFile(index, -1)}
                                  className="control-btn move-up-btn"
                                  title={t.buttons.moveUp}
                                  aria-label={t.buttons.moveUp}
                                >
                                  ↑
                                </button>
                              )}
                              {index < newFilePreviews.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() => moveNewFile(index, 1)}
                                  className="control-btn move-down-btn"
                                  title={t.buttons.moveDown}
                                  aria-label={t.buttons.moveDown}
                                >
                                  ↓
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemoveNewFile(index)}
                                className="control-btn delete-btn"
                                title={t.buttons.delete}
                                aria-label={t.buttons.delete}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                          <span className="filename">{preview.name}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {error && <div className="error-message">{error}</div>}

              {/* Объявление сохранено, а файлы остались лежать. Молчать об этом
                  нельзя: снимок пропал из объявления, но открыт по прямой ссылке. */}
              {imageCleanupFailed > 0 && (
                <div className="error-message">
                  {isEnglish
                    ? `Saved, but ${imageCleanupFailed} photo(s) could not be removed from storage`
                    : isRussian
                      ? `Сохранено, но ${imageCleanupFailed} фото не удалось убрать из хранилища`
                      : `Saxlanıldı, amma ${imageCleanupFailed} şəkil anbardan silinmədi`}
                </div>
              )}

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => navigate('/dashboard/review?tab=allListings')}
                  disabled={isSubmitting}
                >
                  {t.form.cancel}
                </button>
                <button type="submit" className="btn btn-accent" disabled={isSubmitting} aria-busy={isSubmitting}>
                  {isSubmitting && <InlineSpinner label={t.messages.loading} />}
                  {isSubmitting
                    ? t.messages.loading
                    : (isEnglish ? 'Save Changes' : isRussian ? 'Сохранить изменения' : 'Dəyişiklikləri Saxla')}
                </button>
              </div>
            </form>
          )}
        </div>
      </section>
    </>
  )
}
