'use client'

import React from 'react'
import {OptimizedImage} from '@/components/optimized-image'
import { Link } from '@/lib/navigation'
import { useLanguage } from '@/components/providers'
import { useAuth } from '@/components/providers'
import { toggleFavorite, isPropertyFavorited } from '../../services/favorites-service'
import { Property, Language } from '@birklik/core/types'
import { isTierActive } from '@birklik/core/utils/premium-helper'
import { cities, districtLabel } from '@birklik/core/data'
import * as logger from '../../services/logger'
import {NO_IMAGE_PLACEHOLDER} from '@/lib/images'
import {pickLocalized} from '@birklik/core/utils/localized'

interface PropertyCardProps {
  property: Property
  checkIn?: string
  checkOut?: string
  isCompact?: boolean
  priority?: boolean
  onFavoriteToggle?: (propertyId: string, isFavorited: boolean) => void
}

export const PropertyCard = React.memo<PropertyCardProps>(({
  property,
  checkIn,
  checkOut,
  isCompact = false,
  priority = false,
  onFavoriteToggle
}) => {
  const { language, t } = useLanguage()
  const { user, isAuthenticated } = useAuth()
  const [isFavoriting, setIsFavoriting] = React.useState(false)
  const [isFavorited, setIsFavorited] = React.useState(
    isPropertyFavorited(property.favorites, user?.id ?? '')
  )

  // Sync isFavorited state when user changes
  React.useEffect(() => {
    setIsFavorited(isPropertyFavorited(property.favorites, user?.id ?? ''))
  }, [user?.id, property.favorites])

  // ⚠️ Правило «каким языком показать» — из ядра. Оно было написано здесь и ещё
  // в одиннадцати местах, причём в приложении копии расходились между собой:
  // объявление с пустым `az` и заполненным `en` на сайте показывало английский,
  // а в приложении — пустую строку. Пункт 34 аудита 2026-12-24.
  const getLocalizedText = (text: Partial<Record<Language, string>>) =>
    pickLocalized(text, language)

  const locationLabel = (() => {
    if (property.city) {
      const c = cities.find(x => x.value === property.city)
      if (c) return language === 'en' ? c.en : language === 'ru' ? (c.ru || c.az) : c.az
      return property.city
    }
    return districtLabel(property.district, t)
  })()

  const nights = React.useMemo(() => {
    if (!checkIn || !checkOut) return 0
    const checkInDate = new Date(checkIn)
    const checkOutDate = new Date(checkOut)
    const diff = checkOutDate.getTime() - checkInDate.getTime()
    return Math.ceil(diff / (1000 * 60 * 60 * 24))
  }, [checkIn, checkOut])

  const handleFavoriteClick = async (e: React.MouseEvent) => {
    e.preventDefault()
    
    if (!isAuthenticated || !user) {
      alert(t.property.signInBookmark)
      return
    }

    setIsFavoriting(true)
    try {
      await toggleFavorite(property.id, user.id, isFavorited)
      setIsFavorited(!isFavorited)
      onFavoriteToggle?.(property.id, !isFavorited)
    } catch (error) {
      logger.error('Error toggling favorite:', error)
      alert(t.messages.errorUpdatingFavorites)
    } finally {
      setIsFavoriting(false)
    }
  }

  const totalPrice = nights > 0 ? property.price.daily * nights : property.price.daily

  // Значок показывается, только если совпадает тариф И не вышел срок.
  // До этого Premium проверял одну дату, не глядя на тариф, а VIP — один тариф,
  // не глядя на дату: снятый Premium продолжал светиться, а корона VIP не гасла
  // после окончания оплаченного срока вовсе.
  const isPremium = React.useMemo(() => isTierActive(property, 'premium'), [property])
  const isVIP = React.useMemo(() => isTierActive(property, 'vip'), [property])

  return (
    <div className="property-card">
      <Link to={`/property/${property.id}`} className="property-image">
        <OptimizedImage
          src={property.images?.[0] || NO_IMAGE_PLACEHOLDER}
          alt={getLocalizedText(property.title)}
          width={900}
          height={563}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
        />
        <div className={`property-badges${isCompact ? ' compact' : ''}`}>
          {isVIP && (
            <div className="badge badge-vip" title={t.dashboard.vipListing}>
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 20" fill="currentColor" width="13" height="11" aria-hidden="true">
                <path d="M2 18h20v2H2v-2zM2 15L5 4l5 5 2-7 2 7 5-5 3 11H2z"/>
              </svg>
              VIP
            </div>
          )}
          {isPremium && (
            <div className="badge badge-premium" title={t.dashboard.premiumListing}>
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="12" height="12" aria-hidden="true">
                <polygon points="12,2 22,10 12,22 2,10"/>
              </svg>
              Premium
            </div>
          )}
          {property.amenities?.includes('pool') && (
            <div className="property-pool-badge" title={t?.amenities?.pool || 'Pool'}>
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" width="16" height="10" aria-hidden="true">
                <path d="M2 5c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0 5-3.5 7.5 0"/>
                <path d="M2 11c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0 5-3.5 7.5 0"/>
              </svg>
              <span>{t?.amenities?.pool || 'Pool'}</span>
            </div>
          )}
        </div>
      </Link>
      
      <button
        onClick={handleFavoriteClick}
        disabled={isFavoriting}
        className={['property-favorite-btn', isFavorited ? 'bookmarked' : '', isCompact ? 'compact' : ''].filter(Boolean).join(' ')}
        title={!isAuthenticated ? t.property.signInToBookmark : ''}
        aria-label="Add to bookmarks"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
        </svg>
      </button>
      
      <div className="property-content">
        <Link to={`/property/${property.id}`} className="property-title-link">
          <h3 className="property-title">{getLocalizedText(property.title)}</h3>
        </Link>
        
        <p className="property-location">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
          {locationLabel}
        </p>

        <div className="property-features">
          <span className="feature">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
              <polyline points="9 22 9 12 15 12 15 22"/>
            </svg>
            {property.rooms}
          </span>
          {property.minGuests || property.maxGuests ? (
            <span className="feature" title={t.property.guests}>
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                <circle cx="9" cy="7" r="4"/>
                <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
              </svg>
              {property.minGuests && property.maxGuests 
                ? `${property.minGuests}-${property.maxGuests}`
                : property.maxGuests || property.minGuests
              }
            </span>
          ) : null}
          <span className="feature">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            </svg>
            {property.area}{t.property.sqm}
          </span>
          {property.views !== undefined && (
            <span className="feature views-count" title={t.property.views}>
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              {property.views}
            </span>
          )}
          {property.likes && property.likes.length > 0 && (
            <span className="feature likes-count" title={t.common.likes}>
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
              </svg>
              {property.likes.length}
            </span>
          )}
        </div>

        <div className="property-footer">
          <div className="property-price">
            {nights > 0 && (
              <div className="price-info">
                <div className="price-nights">
                  {nights} {nights !== 1 ? t.common.nights : t.common.night}
                </div>
                <div className="price-breakdown">
                  <span className="price-per-night">{property.price.daily} {property.price.currency}/{t.property.perNight}</span>
                  <span className="price-total">{totalPrice} {property.price.currency}</span>
                </div>
              </div>
            )}
            {nights === 0 && (
              <>
                <span className="price-value">{property.price.daily} {property.price.currency}</span>
                <span className="price-period">/{t.property.perNight}</span>
              </>
            )}
          </div>
          
          {property.rating && (
            <div className="property-rating rating">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
              </svg>
              <span>{property.rating}</span>
              <span className="reviews-count">({property.reviews})</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
})

PropertyCard.displayName = 'PropertyCard'
