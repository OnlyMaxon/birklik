'use client'

import React from 'react'
import {useSearchParams, Link, useNavigate} from '@/lib/navigation'
import {InlineSpinner, ListingRowsSkeleton} from '@/components'
import {useLanguage} from '@/components/providers'
import { deleteCommentFromProperty, commentsForModeration, CommentWithProperty, getAllProperties, deleteProperty, rejectProperty, getAllBookings, deleteBooking, editBooking, BookingConflictError } from '@/services'
import { sendNotification } from '@/services/notifications-service'
import { getAllReports, closeReport } from '@/services/report-service'
import { getAllUsers, getEmailVerifiedMap, UserRecord } from '@/services/user-service'
import { getRevenueMonths } from '@/services/revenue-service'
import { getClientErrorReports, type ClientErrorReport } from '@/services/diagnostics-service'
import * as logger from '@/services/logger'
import { setUserBlocked } from '@/services/block-service'
import { Language, Property, CommentReport, Booking, MonthlyRevenue } from '@birklik/core/types'
import { cities, districtLabel } from '@birklik/core/data'
import { ReportsTab } from './reports-tab'
import {NO_IMAGE_PLACEHOLDER} from '@/lib/images'
import {pickLocalized} from '@birklik/core/utils/localized'

// ⚠️ `reports` — это ЖАЛОБЫ на комментарии, так было с самого начала. Месячный
// отчёт пришлось назвать иначе, иначе адрес `?tab=reports` вёл бы в два места.
// ⚠️ `submissions` — донесения о том, чем кончилась ПОДАЧА объявления. Третье
// слово с корнем «отчёт» в этом файле, поэтому названо иначе совсем: `reports`
// уже заняты жалобами, `monthlyReports` — месячным сводом.
type ModerationTab = 'posts' | 'comments' | 'reports' | 'allListings' | 'bookings' | 'people' | 'monthlyReports' | 'submissions'

// Статусы броней берём из самих данных, а не из типа Booking: часть старых записей
// лежит со статусом 'active', которого в типе нет.
const KNOWN_BOOKING_STATUSES = ['pending', 'approved', 'cancellation_requested', 'rejected', 'cancelled']

// Сколько ночей выйдет при выбранных датах. null — даты ещё не заданы или выезд
// не позже заезда; в этом случае сохранять нечего, и кнопка блокируется.
const nightsBetween = (checkIn: string, checkOut: string): number | null => {
  if (!checkIn || !checkOut || checkOut <= checkIn) return null
  return Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000)
}

export const ModerationQueue: React.FC = () => {
  const { language, t } = useLanguage()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const tabParam = searchParams.get('tab') as ModerationTab | null
  const [activeTab, setActiveTab] = React.useState<ModerationTab>(tabParam || 'posts')
  const [pendingListings, setPendingListings] = React.useState<Property[]>([])
  const [allComments, setAllComments] = React.useState<CommentWithProperty[]>([])
  const [allReports, setAllReports] = React.useState<CommentReport[]>([])
  const [allListings, setAllListings] = React.useState<Property[]>([])
  const [allBookings, setAllBookings] = React.useState<Booking[]>([])
  const [isDeletingBooking, setIsDeletingBooking] = React.useState<string | null>(null)
  const [editingBookingId, setEditingBookingId] = React.useState<string | null>(null)
  const [editingDates, setEditingDates] = React.useState<{ checkIn: string; checkOut: string } | null>(null)
  const [isSavingBooking, setIsSavingBooking] = React.useState(false)
  const [bookingSearch, setBookingSearch] = React.useState('')
  const [bookingStatusFilter, setBookingStatusFilter] = React.useState<string>('all')
  const [bookingSortOrder, setBookingSortOrder] = React.useState<'newest' | 'oldest'>('newest')
  const [searchQuery, setSearchQuery] = React.useState('')
  const [isLoading, setIsLoading] = React.useState(true)
  const [isDeletingComment, setIsDeletingComment] = React.useState<string | null>(null)
  const [isClosingReport, setIsClosingReport] = React.useState<string | null>(null)
  const [isDeletingListing, setIsDeletingListing] = React.useState<string | null>(null)
  const [allUsers, setAllUsers] = React.useState<UserRecord[]>([])
  /**
   * Кто подтвердил почту. Берётся у Firebase Auth через свой адрес, в базе
   * этого признака нет — разбор в шапке `getEmailVerifiedMap`.
   *
   * ⚠️ Отказ запоминается отдельно: пометка стоит только у неподтверждённых,
   * то есть её отсутствие читается как «подтверждён». Молчаливый отказ показал
   * бы всех подтверждёнными.
   */
  const [emailVerified, setEmailVerified] = React.useState<Record<string, boolean>>({})
  const [emailCheckFailed, setEmailCheckFailed] = React.useState(false)
  const [submissionReports, setSubmissionReports] = React.useState<ClientErrorReport[]>([])
  const [submissionsFailed, setSubmissionsFailed] = React.useState(false)
  const [submissionsOnlyErrors, setSubmissionsOnlyErrors] = React.useState(true)
  const [userSearch, setUserSearch] = React.useState('')
  const [selectedUser, setSelectedUser] = React.useState<UserRecord | null>(null)
  // Блокировка человека. Окно подтверждения отдельное от окна профиля:
  // причина обязательна, и место для неё в карточке профиля не нашлось бы.
  const [blockTarget, setBlockTarget] = React.useState<UserRecord | null>(null)
  const [blockReason, setBlockReason] = React.useState('')
  const [isBlocking, setIsBlocking] = React.useState(false)
  const [error, setError] = React.useState('')
  const [showRejectModal, setShowRejectModal] = React.useState(false)
  const [selectedPropertyForReject, setSelectedPropertyForReject] = React.useState<Property | null>(null)
  const [rejectReason, setRejectReason] = React.useState('')
  const [isRejectingProperty, setIsRejectingProperty] = React.useState(false)
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'active' | 'pending' | 'inactive' | 'draft'>('all')
  const [dateSortOrder, setDateSortOrder] = React.useState<'newest' | 'oldest'>('newest')
  // Выручка по месяцам. Отдельный признак отказа, а не пустой список: «ещё не
  // было покупок» и «не дали прочитать» выглядят одинаково, а значат разное.
  const [revenueMonths, setRevenueMonths] = React.useState<MonthlyRevenue[]>([])
  const [revenueFailed, setRevenueFailed] = React.useState(false)

  // Sync activeTab with URL search params
  React.useEffect(() => {
    if (tabParam) {
      setActiveTab(tabParam)
    }
  }, [tabParam])

  const loadPendingListings = React.useCallback(async () => {
    setIsLoading(true)
    setError('')
    // ⚠️ `properties` читается РОВНО ОДИН РАЗ. Раньше здесь стояло три запроса к
    // той же коллекции: ожидающие, активные ради отзывов и все подряд — и так
    // на каждое открытие модераторки и каждое обновление списка. Ожидающие и
    // отзывы выводятся из полного списка ниже, своих запросов им не нужно.
    // Пункт 26 аудита 2026-12-24.
    const [reports, allProps, users, bookings, revenue, verified, submissions] = await Promise.all([
      getAllReports(),
      getAllProperties(),
      getAllUsers(),
      getAllBookings(),
      getRevenueMonths(),
      getEmailVerifiedMap(),
      // ⚠️ Отказ оборачивается ЗДЕСЬ, а не внутри службы. Вокруг `Promise.all`,
      // а не `allSettled`: брось эта выборка исключение — не загрузилась бы вся
      // страница модерации. А глотать отказ нельзя, иначе «читать не дали» и
      // «донесений нет» выглядят одинаково. Та же пара, что у выручки и у
      // проверки почты ниже.
      getClientErrorReports()
        .then(items => ({items, failed: false}))
        .catch(error => {
          logger.error('Не удалось прочитать донесения о подаче:', error)
          return {items: [] as ClientErrorReport[], failed: true}
        })
    ])
    // Ожидающие — отбором из того же списка. Порядок сохраняется: он уже
    // выстроен в `getAllProperties`, свежие сверху.
    setPendingListings(allProps.filter(property => property.status === 'pending'))
    setAllComments(commentsForModeration(allProps))
    setAllReports(reports)
    setAllListings(allProps)
    setAllUsers(users)
    setAllBookings(bookings)
    setRevenueMonths(revenue.months)
    setRevenueFailed(revenue.failed)
    setEmailVerified(verified.map)
    setEmailCheckFailed(verified.failed)
    setSubmissionReports(submissions.items)
    setSubmissionsFailed(submissions.failed)
    setIsLoading(false)
  }, [])

  /**
   * Подтверждённая блокировка или разблокировка.
   *
   * Список перезагружается целиком: вместе с человеком меняются и его
   * объявления — уходят с витрины или возвращаются, — а они видны на других
   * закладках этой же страницы.
   */
  const applyBlock = async () => {
    if (!blockTarget) return
    const blocking = blockTarget.blocked !== true

    setIsBlocking(true)
    setError('')
    try {
      await setUserBlocked(blockTarget.id, blocking, blocking ? blockReason.trim() : '')
      setBlockTarget(null)
      setBlockReason('')
      // Окно профиля закрываем: данные в нём уже устарели, а предлагать
      // «Заблокировать» тому, кого только что заблокировали, хуже, чем закрыть.
      setSelectedUser(null)
      await loadPendingListings()
    } catch {
      setError(t.moderation.blockFailed)
    } finally {
      setIsBlocking(false)
    }
  }

  const removeBooking = async (id: string) => {
    setIsDeletingBooking(id)
    setError('')

    const ok = await deleteBooking(id)
    if (!ok) {
      setError(language === 'en' ? 'Could not delete booking.' : language === 'ru' ? 'Не удалось удалить бронирование.' : 'Rezervasiyanı silmək mümkün olmadı.')
      setIsDeletingBooking(null)
      return
    }

    await loadPendingListings()
    setIsDeletingBooking(null)
  }

  const startEditingBooking = (booking: Booking) => {
    setError('')
    setEditingBookingId(booking.id)
    setEditingDates({ checkIn: booking.checkInDate, checkOut: booking.checkOutDate })
  }

  const cancelEditingBooking = () => {
    setEditingBookingId(null)
    setEditingDates(null)
  }

  // Срок и сумму пересчитывает editBooking по датам — здесь их не передаём.
  // Стоимость пересчитывается по ставке самой брони, а не по цене объявления:
  // цена могла с тех пор измениться, а договаривались по записанной.
  const saveBookingDates = async () => {
    if (!editingBookingId || !editingDates) return

    if (editingDates.checkOut <= editingDates.checkIn) {
      setError(language === 'en' ? 'Check-out must be after check-in.' : language === 'ru' ? 'Выезд должен быть позже заезда.' : 'Çıxış tarixi girişdən sonra olmalıdır.')
      return
    }

    setIsSavingBooking(true)
    setError('')

    try {
      const updated = await editBooking(editingBookingId, {
        checkInDate: editingDates.checkIn,
        checkOutDate: editingDates.checkOut
      })

      if (!updated) {
        setError(language === 'en' ? 'Could not update booking.' : language === 'ru' ? 'Не удалось изменить бронирование.' : 'Rezervasiyanı dəyişmək mümkün olmadı.')
        return
      }

      setAllBookings(prev => prev.map(b => (b.id === updated.id ? updated : b)))
      cancelEditingBooking()
    } catch (err) {
      // Пересечение с другой бронью — осмысленный отказ, а не сбой.
      if (err instanceof BookingConflictError) {
        setError(language === 'en' ? 'These dates overlap another booking.' : language === 'ru' ? 'Эти даты пересекаются с другой бронью.' : 'Bu tarixlər başqa rezervasiya ilə üst-üstə düşür.')
      } else {
        setError(language === 'en' ? 'Could not update booking.' : language === 'ru' ? 'Не удалось изменить бронирование.' : 'Rezervasiyanı dəyişmək mümkün olmadı.')
      }
    } finally {
      setIsSavingBooking(false)
    }
  }

  React.useEffect(() => {
    loadPendingListings()
  }, [loadPendingListings])

  const deleteComment = async (propertyId: string, commentId: string) => {
    setIsDeletingComment(commentId)
    setError('')

    const ok = await deleteCommentFromProperty(propertyId, commentId)
    if (!ok) {
      setError(language === 'en' ? 'Could not delete comment.' : language === 'ru' ? 'Не удалось удалить комментарий.' : 'Şərhi silmək mümkün olmadı.')
      setIsDeletingComment(null)
      return
    }

    await loadPendingListings()
    setIsDeletingComment(null)
  }

  const handleCloseReport = async (reportId: string, commentDeleted: boolean) => {
    setIsClosingReport(reportId)
    setError('')

    const ok = await closeReport(reportId, commentDeleted)
    if (!ok) {
      setError(language === 'en' ? 'Could not close report.' : language === 'ru' ? 'Не удалось закрыть жалобу.' : 'Şikayyəti bağlamaq mümkün olmadı.')
      setIsClosingReport(null)
      return
    }

    await loadPendingListings()
    setIsClosingReport(null)
  }

  const deleteListing = async (id: string) => {
    setIsDeletingListing(id)
    setError('')

    const ok = await deleteProperty(id)
    if (!ok) {
      setError(language === 'en' ? 'Could not delete listing.' : language === 'ru' ? 'Не удалось удалить объявление.' : 'Elanı silmək mümkün olmadı.')
      setIsDeletingListing(null)
      return
    }

    await loadPendingListings()
    setIsDeletingListing(null)
  }

  const handleRejectPropertyClick = (property: Property) => {
    setSelectedPropertyForReject(property)
    setShowRejectModal(true)
    setRejectReason('')
    setError('')
  }

  const handleConfirmRejectProperty = async () => {
    if (!selectedPropertyForReject || !rejectReason.trim()) {
      setError(language === 'en' ? 'Please provide a rejection reason' : language === 'ru' ? 'Укажите причину отказа' : 'Rədd səbəbini qeyd edin')
      return
    }

    setIsRejectingProperty(true)
    setError('')

    try {
      // Send rejection notification to owner
      if (selectedPropertyForReject.ownerId) {
        await sendNotification({
          kind: 'listingRejected',
          language,
          propertyId: selectedPropertyForReject.id,
          rejectionReason: rejectReason
        })
      }

      // Remove property from moderation queue
      const rejected = await rejectProperty(selectedPropertyForReject.id)
      if (!rejected) {
        setError(language === 'en' ? 'Could not reject listing.' : language === 'ru' ? 'Не удалось отклонить объявление.' : 'Elanı rədd etmək mümkün olmadı.')
        setIsRejectingProperty(false)
        return
      }

      // Close modal and refresh list
      setShowRejectModal(false)
      setSelectedPropertyForReject(null)
      setRejectReason('')
      await loadPendingListings()
    } catch (err) {
      setError(language === 'en' ? 'Error rejecting listing' : language === 'ru' ? 'Ошибка при отклонении' : 'Elan rədd edilərkən xəta')
      setIsRejectingProperty(false)
    }
  }

  // ⚠️ Правило «каким языком показать» — из ядра. Оно было написано здесь и ещё
  // в одиннадцати местах, причём в приложении копии расходились между собой:
  // объявление с пустым `az` и заполненным `en` на сайте показывало английский,
  // а в приложении — пустую строку. Пункт 34 аудита 2026-12-24.
  const getLocalizedText = (text: Partial<Record<Language, string>>) =>
    pickLocalized(text, language)

  const isTierExpired = (expiresAt?: string) => !!expiresAt && new Date(expiresAt) < new Date()

  const formatDate = (iso?: string) => {
    if (!iso) return ''
    return new Date(iso).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-Latn-AZ')
  }

  const bookingStatusLabel = (status: string) => {
    if (status === 'all') return language === 'en' ? 'All' : language === 'ru' ? 'Все' : 'Hamısı'
    if (status === 'pending') return language === 'en' ? 'Pending' : language === 'ru' ? 'Ожидает' : 'Gözləyir'
    if (status === 'approved') return language === 'en' ? 'Approved' : language === 'ru' ? 'Подтверждено' : 'Təsdiqlənib'
    if (status === 'cancellation_requested') return language === 'en' ? 'Cancellation asked' : language === 'ru' ? 'Запрос отмены' : 'Ləğv sorğusu'
    if (status === 'rejected') return language === 'en' ? 'Rejected' : language === 'ru' ? 'Отклонено' : 'Rədd edilib'
    if (status === 'cancelled') return language === 'en' ? 'Cancelled' : language === 'ru' ? 'Отменено' : 'Ləğv edilib'
    return status // старая запись с неизвестным статусом — показываем как есть
  }

  return (
    <>
      <section className="moderation-page">
        <div className="container moderation-layout">
          <div className="moderation-content-wrapper">
            <div className="moderation-header">
              <h1>{language === 'en' ? 'Moderation' : language === 'ru' ? 'Модерация' : 'Moderasiya'}</h1>
              <p>{language === 'en' ? 'Review pending listings and comments.' : language === 'ru' ? 'Проверьте ожидающие объявления и комментарии.' : 'Gözləyən elanları və şərhləri yoxlayın.'}</p>
            </div>

            {/* Tabs */}
          <div className="moderation-tabs">
            <button
              className={`tab-btn ${activeTab === 'posts' ? 'active' : ''}`}
              onClick={() => setActiveTab('posts')}
            >
              {language === 'en' ? 'Listings' : language === 'ru' ? 'Объявления' : 'Elanlar'} ({pendingListings.length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'comments' ? 'active' : ''}`}
              onClick={() => setActiveTab('comments')}
            >
              {language === 'en' ? 'Comments' : language === 'ru' ? 'Комментарии' : 'Şərhlər'} ({allComments.length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'reports' ? 'active' : ''}`}
              onClick={() => setActiveTab('reports')}
            >
              {language === 'en' ? 'Reports' : language === 'ru' ? 'Жалобы' : 'Şikayətlər'} ({allReports.filter(r => r.status === 'open').length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'allListings' ? 'active' : ''}`}
              onClick={() => setActiveTab('allListings')}
            >
              {language === 'en' ? 'All Listings' : language === 'ru' ? 'Все объявления' : 'Bütün Elanlar'} ({allListings.length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'bookings' ? 'active' : ''}`}
              onClick={() => setActiveTab('bookings')}
            >
              {/*
                ⚠️ В числе ТОЛЬКО ожидающие, а не все брони. Решение владельца
                2026-11-22: число на вкладке — это «сколько дел», а подтверждённые
                и отклонённые брони дела собой не требуют. Раньше стояло
                `allBookings.length`, и счётчик рос навсегда: он показывал объём
                архива, то есть не говорил ничего.
              */}
              {language === 'en' ? 'Bookings' : language === 'ru' ? 'Бронирования' : 'Rezervasiyalar'} ({allBookings.filter(b => b.status === 'pending').length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'people' ? 'active' : ''}`}
              onClick={() => setActiveTab('people')}
            >
              {t.moderation.peopleTab} ({allUsers.length})
            </button>
            <button
              className={`tab-btn ${activeTab === 'monthlyReports' ? 'active' : ''}`}
              onClick={() => setActiveTab('monthlyReports')}
            >
              {t.moderation.reportsTab}
            </button>
            <button
              className={`tab-btn ${activeTab === 'submissions' ? 'active' : ''}`}
              onClick={() => setActiveTab('submissions')}
            >
              {/*
                В числе — только ОТКАЗЫ, по той же мысли, что у броней: число на
                вкладке означает «сколько дел». Успешные подачи здесь нужны как
                знаменатель и видны переключателем внутри.
              */}
              {language === 'en' ? 'Submissions' : language === 'ru' ? 'Донесения' : 'Göndərmələr'} ({submissionReports.filter(r => r.outcome === 'error').length})
            </button>
          </div>

          {error && <div className="error-message">{error}</div>}

          {isLoading ? (
            <ListingRowsSkeleton />
          ) : activeTab === 'posts' ? (
            // POSTS TAB
            pendingListings.length === 0 ? (
              <div className="moderation-empty card">
                <p>{language === 'en' ? 'No pending listings right now.' : language === 'ru' ? 'Сейчас нет объявлений в ожидании.' : 'Hazırda gözləyən elan yoxdur.'}</p>
              </div>
            ) : (
              <div className="moderation-list">
                {pendingListings.map((listing) => (
                  <article key={listing.id} className="moderation-item card">
                    <img src={listing.images?.[0] || NO_IMAGE_PLACEHOLDER} alt={getLocalizedText(listing.title)} className="moderation-image" />

                    <div className="moderation-content">
                      <div className="ml-title-row">
                        <h3>{getLocalizedText(listing.title)}</h3>
                        <div className="ml-badges">
                          <span className="ml-status ml-status--pending">
                            {language === 'en' ? 'Pending' : language === 'ru' ? 'Модерация' : 'Gözləyir'}
                          </span>
                          {listing.listingTier === 'vip'
                            ? <span className="ml-tier ml-tier--vip">👑 VIP</span>
                            : listing.listingTier === 'premium'
                            ? <span className="ml-tier ml-tier--premium">⭐ Premium</span>
                            : <span className="ml-tier ml-tier--standard">{language === 'en' ? 'Standard' : language === 'ru' ? 'Стандарт' : 'Standart'}</span>
                          }
                        </div>
                      </div>
                      <p className="moderation-meta">
                        {listing.price.daily} {listing.price.currency} / {t.property.perNight}
                        {' · '}
                        {(() => { if (listing.city) { const c = cities.find(x => x.value === listing.city); if (c) return language === 'en' ? c.en : language === 'ru' ? (c.ru || c.az) : c.az; return listing.city } return districtLabel(listing.district, t) })()}
                      </p>
                      <p className="moderation-description">{getLocalizedText(listing.description)}</p>
                      <p className="moderation-owner">
                        <strong>{language === 'en' ? 'Owner:' : language === 'ru' ? 'Владелец:' : 'Sahib:'}</strong> {listing.owner?.name || '—'} · {listing.owner?.phone || '—'}
                      </p>
                    </div>

                    <div className="moderation-actions">
                      <Link to={`/dashboard/review/${listing.id}`} className="btn btn-primary btn-sm">
                        {language === 'en' ? 'Review' : language === 'ru' ? 'Проверить' : 'Bax'}
                      </Link>
                      <button
                        type="button"
                        className="btn btn-sm ml-delete-btn"
                        onClick={() => handleRejectPropertyClick(listing)}
                      >
                        {language === 'en' ? 'Reject' : language === 'ru' ? 'Отклонить' : 'Rədd Et'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )
          ) : activeTab === 'comments' ? (
            // COMMENTS TAB
            allComments.length === 0 ? (
              <div className="moderation-empty card">
                <p>{language === 'en' ? 'No comments to moderate.' : language === 'ru' ? 'Нет комментариев для модерации.' : 'Moderasiya üçün şərh yoxdur.'}</p>
              </div>
            ) : (
              <div className="moderation-list">
                {allComments.map((item) => (
                  <article key={`${item.propertyId}-${item.comment.id}`} className="moderation-comment card">
                    <div className="comment-header">
                      <strong>{item.comment.userName}</strong>
                      <span className="comment-date">
                        {new Date(item.comment.createdAt).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-Latn-AZ')}
                      </span>
                    </div>
                    
                    <div className="comment-property">
                      <span className="property-label">
                        {language === 'en' ? 'On property:' : language === 'ru' ? 'На объявление:' : 'Elan üzrə:'}
                      </span>
                      <Link to={`/property/${item.propertyId}`} className="property-link">
                        {item.propertyTitle}
                      </Link>
                    </div>

                    <p className="comment-text">{item.comment.text}</p>

                    <div className="moderation-actions">
                      <button
                        type="button"
                        className="btn btn-sm ml-delete-btn"
                        onClick={() => deleteComment(item.propertyId, item.comment.id)}
                        disabled={isDeletingComment === item.comment.id}
                        aria-busy={isDeletingComment === item.comment.id}
                      >
                        {isDeletingComment === item.comment.id && <InlineSpinner label={t.messages.loading} />}
                        {isDeletingComment === item.comment.id ? t.messages.loading : (language === 'en' ? 'Delete' : language === 'ru' ? 'Удалить' : 'Sil')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )
          ) : activeTab === 'reports' ? (
            // REPORTS TAB
            allReports.length === 0 ? (
              <div className="moderation-empty card">
                <p>{language === 'en' ? 'No comment reports.' : language === 'ru' ? 'Нет жалоб на комментарии.' : 'Şərhlər haqqında şikayyət yoxdur.'}</p>
              </div>
            ) : (
              <div className="moderation-list">
                {allReports.map((report) => (
                  <article key={report.id} className="moderation-comment card">
                    <div className={`report-meta ${report.status === 'open' ? 'report-meta--open' : 'report-meta--closed'}`}>
                      <div className="report-header">
                        <strong className="report-id">
                          {language === 'en' ? 'Report' : language === 'ru' ? 'Жалоба' : 'Şikayyət'} #{report.id.slice(0, 8)}
                        </strong>
                        <span className={`report-status ${report.status === 'open' ? 'report-status--open' : 'report-status--closed'}`}>
                          {report.status === 'open'
                            ? (language === 'en' ? 'Open' : language === 'ru' ? 'Открыто' : 'Açıq')
                            : (language === 'en' ? 'Closed' : language === 'ru' ? 'Закрыто' : 'Bağlı')}
                        </span>
                      </div>
                      <p className="report-field">
                        <strong>{language === 'en' ? 'Reason:' : language === 'ru' ? 'Причина:' : 'Səbəb:'}</strong> {report.reason}
                      </p>
                      <p className="report-field">
                        <strong>{language === 'en' ? 'Reported by:' : language === 'ru' ? 'Пожаловался:' : 'Bildirən:'}</strong> {report.reportedByName}
                      </p>
                      {report.details && (
                        <p className="report-field report-field--italic">
                          <strong>{language === 'en' ? 'Details:' : language === 'ru' ? 'Детали:' : 'Detallar:'}</strong> {report.details}
                        </p>
                      )}
                    </div>

                    <div className="report-quote">
                      <p>"{report.commentText.substring(0, 150)}{report.commentText.length > 150 ? '...' : ''}"</p>
                    </div>

                    {report.status === 'open' && (
                      <div className="moderation-actions">
                        <Link to={`/property/${report.propertyId}#comment-${report.commentId}`} className="btn btn-ghost btn-sm">
                          {language === 'en' ? 'View' : language === 'ru' ? 'Просмотр' : 'Bax'}
                        </Link>
                        <button
                          type="button"
                          className="btn btn-sm ml-delete-btn"
                          onClick={async () => {
                            await deleteComment(report.propertyId, report.commentId)
                            await handleCloseReport(report.id, true)
                          }}
                          disabled={isDeletingComment === report.commentId || isClosingReport === report.id}
                          aria-busy={isDeletingComment === report.commentId || isClosingReport === report.id}
                        >
                          {(isDeletingComment === report.commentId || isClosingReport === report.id) && <InlineSpinner label={t.messages.loading} />}
                          {isDeletingComment === report.commentId || isClosingReport === report.id
                            ? t.messages.loading
                            : (language === 'en' ? 'Delete & Close' : language === 'ru' ? 'Удалить & Закрыть' : 'Sil & Bağla')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm report-dismiss-btn"
                          onClick={() => handleCloseReport(report.id, false)}
                          disabled={isClosingReport === report.id}
                          aria-busy={isClosingReport === report.id}
                        >
                          {isClosingReport === report.id && <InlineSpinner label={t.messages.loading} />}
                          {isClosingReport === report.id
                            ? t.messages.loading
                            : (language === 'en' ? 'Dismiss' : language === 'ru' ? 'Пропустить' : 'Rədd et')}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )
          ) : activeTab === 'allListings' ? (
            // ALL LISTINGS TAB
            <div>
              <div className="ml-toolbar">
                <input
                  type="text"
                  className="people-search-input"
                  style={{ margin: 0, flex: 1, minWidth: 0 }}
                  placeholder={language === 'en' ? 'Search by title or owner...' : language === 'ru' ? 'Поиск по названию или владельцу...' : 'Ad və ya sahibə görə axtarın...'}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <div className="ml-status-filters">
                  {(['all', 'active', 'pending', 'inactive', 'draft'] as const).map(sf => (
                    <button
                      key={sf}
                      type="button"
                      className={`ml-filter-btn ${statusFilter === sf ? 'active' : ''}`}
                      onClick={() => setStatusFilter(sf)}
                    >
                      {sf === 'all' ? (language === 'en' ? 'All' : language === 'ru' ? 'Все' : 'Hamısı')
                        : sf === 'active' ? (language === 'en' ? 'Active' : language === 'ru' ? 'Активные' : 'Aktiv')
                        : sf === 'pending' ? (language === 'en' ? 'Pending' : language === 'ru' ? 'Модерация' : 'Gözləyir')
                        : sf === 'inactive' ? (language === 'en' ? 'Hidden' : language === 'ru' ? 'Скрытые' : 'Gizli')
                        : (language === 'en' ? 'Drafts' : language === 'ru' ? 'Черновики' : 'Qaralamalar')}
                      {sf !== 'all' && (
                        <span className="ml-filter-count">{allListings.filter(l => l.status === sf).length}</span>
                      )}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ml-filter-btn ml-sort-btn"
                    onClick={() => setDateSortOrder(prev => prev === 'newest' ? 'oldest' : 'newest')}
                  >
                    {dateSortOrder === 'newest'
                      ? (language === 'en' ? '↓ Newest' : language === 'ru' ? '↓ Новые' : '↓ Yeni')
                      : (language === 'en' ? '↑ Oldest' : language === 'ru' ? '↑ Старые' : '↑ Köhnə')}
                  </button>
                </div>
              </div>

              {(() => {
                const filtered = allListings
                  .filter(listing => {
                    const query = searchQuery.toLowerCase()
                    const title = getLocalizedText(listing.title).toLowerCase()
                    const owner = listing.owner?.name.toLowerCase() || ''
                    const matchSearch = !query || title.includes(query) || owner.includes(query)
                    const matchStatus = statusFilter === 'all' || listing.status === statusFilter
                    return matchSearch && matchStatus
                  })
                  .sort((a, b) => {
                    const aMs = a.createdAt ? new Date(a.createdAt).getTime() : 0
                    const bMs = b.createdAt ? new Date(b.createdAt).getTime() : 0
                    return dateSortOrder === 'newest' ? bMs - aMs : aMs - bMs
                  })

                const getStatusBadge = (s?: string) => {
                  if (s === 'active') return <span className="ml-status ml-status--active">{language === 'en' ? 'Active' : language === 'ru' ? 'Активно' : 'Aktiv'}</span>
                  if (s === 'pending') return <span className="ml-status ml-status--pending">{language === 'en' ? 'Moderation' : language === 'ru' ? 'Модерация' : 'Moderasiya'}</span>
                  if (s === 'inactive') return <span className="ml-status ml-status--inactive">{language === 'en' ? 'Hidden' : language === 'ru' ? 'Скрыто' : 'Gizli'}</span>
                  if (s === 'draft') return <span className="ml-status ml-status--draft">{language === 'en' ? 'Draft' : language === 'ru' ? 'Черновик' : 'Qaralama'}</span>
                  return <span className="ml-status ml-status--inactive">{s || '—'}</span>
                }

                const getTierBadge = (tier?: string) => {
                  if (tier === 'vip') return <span className="ml-tier ml-tier--vip">👑 VIP</span>
                  if (tier === 'premium') return <span className="ml-tier ml-tier--premium">⭐ Premium</span>
                  return <span className="ml-tier ml-tier--standard">{language === 'en' ? 'Standard' : language === 'ru' ? 'Стандарт' : 'Standart'}</span>
                }

                if (filtered.length === 0) return (
                  <div className="moderation-empty card">
                    <p>{language === 'en' ? 'No listings found.' : language === 'ru' ? 'Объявлений не найдено.' : 'Elan tapılmadı.'}</p>
                  </div>
                )

                return (
                  <div className="moderation-list">
                    {filtered.map((listing) => {
                      const vipExpired = isTierExpired(listing.vipExpiresAt)
                      const premiumExpired = isTierExpired(listing.premiumExpiresAt)
                      return (
                        <article key={listing.id} className="moderation-item card">
                          <img
                            src={listing.images?.[0] || NO_IMAGE_PLACEHOLDER}
                            alt={getLocalizedText(listing.title)}
                            className="moderation-image"
                          />
                          <div className="moderation-content">
                            <div className="ml-title-row">
                              <h3>{getLocalizedText(listing.title)}</h3>
                              <div className="ml-badges">
                                {getStatusBadge(listing.status)}
                                {getTierBadge(listing.listingTier)}
                              </div>
                            </div>
                            <p className="moderation-meta">
                              {listing.price.daily} {listing.price.currency} / {t.property.perNight}
                              {' · '}
                              {(() => {
                                if (listing.city) {
                                  const c = cities.find(x => x.value === listing.city)
                                  if (c) return language === 'en' ? c.en : language === 'ru' ? (c.ru || c.az) : c.az
                                  return listing.city
                                }
                                return districtLabel(listing.district, t)
                              })()}
                            </p>
                            <p className="moderation-owner">
                              <strong>{language === 'en' ? 'Owner:' : language === 'ru' ? 'Владелец:' : 'Sahib:'}</strong> {listing.owner?.name || '—'} · {listing.owner?.phone || '—'}
                            </p>
                            {listing.createdAt && (
                              <p className="ml-created-at">
                                {language === 'en' ? 'Created:' : language === 'ru' ? 'Создано:' : 'Yaradıldı:'} {formatDate(listing.createdAt)}
                              </p>
                            )}
                            {listing.listingTier === 'vip' && listing.vipExpiresAt && (
                              <p className={`ml-expiry ${vipExpired ? 'ml-expiry--expired' : 'ml-expiry--active'}`}>
                                👑 VIP {vipExpired
                                  ? (language === 'en' ? `expired ${formatDate(listing.vipExpiresAt)}` : language === 'ru' ? `истёк ${formatDate(listing.vipExpiresAt)}` : `bitdi ${formatDate(listing.vipExpiresAt)}`)
                                  : (language === 'en' ? `until ${formatDate(listing.vipExpiresAt)}` : language === 'ru' ? `до ${formatDate(listing.vipExpiresAt)}` : `${formatDate(listing.vipExpiresAt)} qədər`)}
                              </p>
                            )}
                            {listing.listingTier === 'premium' && listing.premiumExpiresAt && (
                              <p className={`ml-expiry ${premiumExpired ? 'ml-expiry--expired' : 'ml-expiry--active'}`}>
                                ⭐ Premium {premiumExpired
                                  ? (language === 'en' ? `expired ${formatDate(listing.premiumExpiresAt)}` : language === 'ru' ? `истёк ${formatDate(listing.premiumExpiresAt)}` : `bitdi ${formatDate(listing.premiumExpiresAt)}`)
                                  : (language === 'en' ? `until ${formatDate(listing.premiumExpiresAt)}` : language === 'ru' ? `до ${formatDate(listing.premiumExpiresAt)}` : `${formatDate(listing.premiumExpiresAt)} qədər`)}
                              </p>
                            )}
                          </div>
                          <div className="moderation-actions">
                            <Link to={`/property/${listing.id}`} className="btn btn-ghost btn-sm">
                              {language === 'en' ? 'View' : language === 'ru' ? 'Просмотр' : 'Bax'}
                            </Link>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => navigate(`/dashboard/moderator-edit/${listing.id}`)}
                            >
                              {language === 'en' ? 'Edit' : language === 'ru' ? 'Изменить' : 'Redaktə Et'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm ml-delete-btn"
                              onClick={() => {
                                if (confirm(language === 'en' ? 'Delete this listing?' : language === 'ru' ? 'Удалить объявление?' : 'Bu elanı silmək istəyirsiniz?')) {
                                  deleteListing(listing.id)
                                }
                              }}
                              disabled={isDeletingListing === listing.id}
                              aria-busy={isDeletingListing === listing.id}
                            >
                              {isDeletingListing === listing.id && <InlineSpinner label={t.messages.loading} />}
                              {isDeletingListing === listing.id ? t.messages.loading : (language === 'en' ? 'Delete' : language === 'ru' ? 'Удалить' : 'Sil')}
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )
              })()}
            </div>
          ) : activeTab === 'bookings' ? (
            // BOOKINGS TAB
            <div>
              <div className="ml-toolbar">
                <input
                  type="text"
                  className="people-search-input"
                  style={{ margin: 0, flex: 1, minWidth: 0 }}
                  placeholder={language === 'en' ? 'Search by guest, phone or listing...' : language === 'ru' ? 'Поиск по гостю, телефону или объявлению...' : 'Qonaq, telefon və ya elana görə axtarın...'}
                  value={bookingSearch}
                  onChange={(e) => setBookingSearch(e.target.value)}
                />
                <div className="ml-status-filters">
                  {/* «Все» и «Ожидает» стоят ВСЕГДА, остальные плашки — по
                      встреченным статусам. Раньше весь список строился по
                      данным, и стоило последней ожидающей брони получить
                      ответ, плашка «Ожидает» исчезала — вместе со способом
                      дождаться следующей. */}
                  {['all', 'pending', ...Array.from(new Set(allBookings.map(b => b.status))).filter(status => status !== 'pending').sort()].map(bf => (
                    <button
                      key={bf}
                      type="button"
                      className={`ml-filter-btn ${bookingStatusFilter === bf ? 'active' : ''}`}
                      onClick={() => setBookingStatusFilter(bf)}
                    >
                      {bookingStatusLabel(bf)}
                      {bf !== 'all' && (
                        <span className="ml-filter-count">{allBookings.filter(b => b.status === bf).length}</span>
                      )}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ml-filter-btn ml-sort-btn"
                    onClick={() => setBookingSortOrder(prev => prev === 'newest' ? 'oldest' : 'newest')}
                  >
                    {bookingSortOrder === 'newest'
                      ? (language === 'en' ? '↓ Newest' : language === 'ru' ? '↓ Новые' : '↓ Yeni')
                      : (language === 'en' ? '↑ Oldest' : language === 'ru' ? '↑ Старые' : '↑ Köhnə')}
                  </button>
                </div>
              </div>

              {(() => {
                // The listing may be gone: rejectProperty and deleteProperty drop the
                // document, and only deleteProperty clears its bookings.
                const listingById = new Map(allListings.map(listing => [listing.id, listing]))

                const filtered = allBookings
                  .filter(booking => {
                    const query = bookingSearch.toLowerCase().trim()
                    const listing = listingById.get(booking.propertyId)
                    const title = listing ? getLocalizedText(listing.title).toLowerCase() : ''
                    const matchSearch = !query
                      || booking.userName?.toLowerCase().includes(query)
                      || booking.userEmail?.toLowerCase().includes(query)
                      || booking.userPhone?.toLowerCase().includes(query)
                      || title.includes(query)
                    const matchStatus = bookingStatusFilter === 'all' || booking.status === bookingStatusFilter
                    return matchSearch && matchStatus
                  })
                  .sort((a, b) => {
                    // Ожидающие — всегда сверху, и переключатель «новые/старые»
                    // этого не меняет: они единственные, что ждёт ответа
                    // модератора, а остальные уже отвечены.
                    const aWaiting = a.status === 'pending' ? 0 : 1
                    const bWaiting = b.status === 'pending' ? 0 : 1
                    if (aWaiting !== bWaiting) return aWaiting - bWaiting
                    const aMs = a.createdAt ? new Date(a.createdAt).getTime() : 0
                    const bMs = b.createdAt ? new Date(b.createdAt).getTime() : 0
                    return bookingSortOrder === 'newest' ? bMs - aMs : aMs - bMs
                  })

                if (filtered.length === 0) return (
                  <div className="moderation-empty card">
                    <p>{language === 'en' ? 'No bookings found.' : language === 'ru' ? 'Бронирований не найдено.' : 'Rezervasiya tapılmadı.'}</p>
                  </div>
                )

                return (
                  <div className="moderation-list">
                    {filtered.map((booking) => {
                      const listing = listingById.get(booking.propertyId)
                      return (
                        <article key={booking.id} className="moderation-comment card">
                          <div className="mb-head">
                            <div className="mb-guest">
                              <strong>{booking.userName || '—'}</strong>
                              <span className="mb-contact">{booking.userPhone || '—'} · {booking.userEmail || '—'}</span>
                            </div>
                            <span className={`mb-status mb-status--${KNOWN_BOOKING_STATUSES.includes(booking.status) ? booking.status : 'unknown'}`}>
                              {bookingStatusLabel(booking.status)}
                            </span>
                          </div>

                          <div className="comment-property">
                            <span className="property-label">
                              {language === 'en' ? 'Listing:' : language === 'ru' ? 'Объявление:' : 'Elan:'}
                            </span>
                            {listing ? (
                              <Link to={`/property/${booking.propertyId}`} className="property-link">
                                {getLocalizedText(listing.title)}
                              </Link>
                            ) : (
                              <span className="mb-orphan">
                                {language === 'en' ? 'listing deleted' : language === 'ru' ? 'объявление удалено' : 'elan silinib'} · {booking.propertyId}
                              </span>
                            )}
                          </div>

                          {editingBookingId === booking.id && editingDates ? (
                            // Правка сроков. Ночи и сумму не спрашиваем: их выводит
                            // editBooking из дат, чтобы бронь не осталась с прежним
                            // сроком при новых датах. Здесь показываем, что получится.
                            <div className="mb-stay mb-stay--editing">
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Check-in' : language === 'ru' ? 'Заезд' : 'Giriş'}</span>
                                <input
                                  type="date"
                                  className="mb-date-input"
                                  value={editingDates.checkIn}
                                  onChange={(e) => setEditingDates(prev => prev && ({ ...prev, checkIn: e.target.value }))}
                                />
                              </div>
                              <span className="mb-stay-arrow">→</span>
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Check-out' : language === 'ru' ? 'Выезд' : 'Çıxış'}</span>
                                <input
                                  type="date"
                                  className="mb-date-input"
                                  value={editingDates.checkOut}
                                  onChange={(e) => setEditingDates(prev => prev && ({ ...prev, checkOut: e.target.value }))}
                                />
                              </div>
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Nights' : language === 'ru' ? 'Ночей' : 'Gecə'}</span>
                                <strong>{nightsBetween(editingDates.checkIn, editingDates.checkOut) ?? '—'}</strong>
                              </div>
                            </div>
                          ) : (
                            <div className="mb-stay">
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Check-in' : language === 'ru' ? 'Заезд' : 'Giriş'}</span>
                                <strong>{formatDate(booking.checkInDate)}</strong>
                              </div>
                              <span className="mb-stay-arrow">→</span>
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Check-out' : language === 'ru' ? 'Выезд' : 'Çıxış'}</span>
                                <strong>{formatDate(booking.checkOutDate)}</strong>
                              </div>
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Nights' : language === 'ru' ? 'Ночей' : 'Gecə'}</span>
                                <strong>{booking.nights}</strong>
                              </div>
                              <div className="mb-stay-item">
                                <span className="mb-stay-label">{language === 'en' ? 'Total' : language === 'ru' ? 'Сумма' : 'Məbləğ'}</span>
                                <strong>{booking.totalPrice} {listing?.price?.currency || 'AZN'}</strong>
                              </div>
                            </div>
                          )}

                          {booking.rejectionReason && (
                            <p className="report-field report-field--italic">
                              <strong>{language === 'en' ? 'Reason:' : language === 'ru' ? 'Причина:' : 'Səbəb:'}</strong> {booking.rejectionReason}
                            </p>
                          )}

                          <p className="ml-created-at">
                            {language === 'en' ? 'Booked:' : language === 'ru' ? 'Забронировано:' : 'Rezerv edilib:'} {formatDate(booking.createdAt)}
                          </p>

                          <div className="moderation-actions">
                            {editingBookingId === booking.id ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  onClick={saveBookingDates}
                                  disabled={
                                    isSavingBooking
                                    || !editingDates
                                    || nightsBetween(editingDates.checkIn, editingDates.checkOut) === null
                                  }
                                >
                                  {isSavingBooking
                                    ? t.messages.loading
                                    : (language === 'en' ? 'Save' : language === 'ru' ? 'Сохранить' : 'Yadda saxla')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={cancelEditingBooking}
                                  disabled={isSavingBooking}
                                >
                                  {language === 'en' ? 'Cancel' : language === 'ru' ? 'Отмена' : 'Ləğv et'}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => startEditingBooking(booking)}
                                disabled={isDeletingBooking === booking.id}
                              >
                                {language === 'en' ? 'Edit dates' : language === 'ru' ? 'Изменить сроки' : 'Tarixləri dəyiş'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm ml-delete-btn"
                              onClick={() => {
                                const dates = `${formatDate(booking.checkInDate)} — ${formatDate(booking.checkOutDate)}`
                                const question = language === 'en'
                                  ? `Delete the booking of ${booking.userName || '—'} (${dates})? This cannot be undone.`
                                  : language === 'ru'
                                  ? `Удалить бронирование ${booking.userName || '—'} (${dates})? Отменить это будет нельзя.`
                                  : `${booking.userName || '—'} rezervasiyasını silmək (${dates})? Bunu geri qaytarmaq olmayacaq.`
                                if (confirm(question)) {
                                  removeBooking(booking.id)
                                }
                              }}
                              disabled={isDeletingBooking === booking.id || editingBookingId === booking.id}
                            >
                              {isDeletingBooking === booking.id
                                ? t.messages.loading
                                : (language === 'en' ? 'Delete booking' : language === 'ru' ? 'Удалить бронь' : 'Rezervasiyanı sil')}
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )
              })()}
            </div>
          ) : activeTab === 'people' ? (
            // PEOPLE TAB
            <div>
              <input
                type="text"
                className="people-search-input"
                placeholder={language === 'en' ? 'Search by name or email...' : language === 'ru' ? 'Поиск по имени или email...' : 'Ad və ya email ilə axtarın...'}
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
              />

              {emailCheckFailed && (
                <div className="people-check-failed">{t.moderation.emailCheckFailed}</div>
              )}

              {allUsers.length === 0 ? (
                <div className="people-empty">
                  {language === 'en' ? 'No users found.' : language === 'ru' ? 'Пользователи не найдены.' : 'İstifadəçi tapılmadı.'}
                </div>
              ) : (
                <div className="people-list">
                  {allUsers
                    .filter(u => {
                      const q = userSearch.toLowerCase()
                      return !q || u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)
                    })
                    .map(u => (
                      <button
                        key={u.id}
                        type="button"
                        className="people-list-item"
                        onClick={() => setSelectedUser(u)}
                      >
                        <div className="people-avatar">
                          {u.avatar
                            ? <img src={u.avatar} alt={u.name} />
                            : (u.name?.charAt(0) || '?').toUpperCase()}
                        </div>
                        <div className="people-info">
                          <div className="people-name">
                            {u.name || '—'}
                            {u.blocked && (
                              <span className="people-blocked-badge">{t.moderation.blockedBadge}</span>
                            )}
                            {/* ⚠️ Пометка стоит ТОЛЬКО у неподтверждённых, зелёной
                                «подтверждён» нет: из 296 учёток подтверждены 199, и
                                пометка на каждой второй строке перестала бы читаться.
                                ⚠️ Отсутствие человека в карте — тоже «не подтверждён»:
                                учётной записи у него нет вовсе (остались профили от
                                удалённых аккаунтов), а не «всё в порядке».
                                ⚠️ При отказе проверки не рисуем НИЧЕГО — иначе показали
                                бы неподтверждёнными всех разом. Об отказе говорит
                                отдельная подпись над списком. */}
                            {!emailCheckFailed && emailVerified[u.id] !== true && (
                              <span className="people-unverified-badge">
                                {t.moderation.emailUnverifiedBadge}
                              </span>
                            )}
                          </div>
                          <div className="people-email">{u.email || '—'}</div>
                        </div>
                        <svg className="people-chevron" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 18 6-6-6-6"/>
                        </svg>
                      </button>
                    ))}
                </div>
              )}
            </div>
          ) : activeTab === 'monthlyReports' ? (
            <ReportsTab
              users={allUsers}
              bookings={allBookings}
              listings={allListings}
              revenue={revenueMonths}
              revenueFailed={revenueFailed}
              language={language}
              t={t}
              bookingStatusLabel={bookingStatusLabel}
              getLocalizedText={getLocalizedText}
              formatDate={formatDate}
            />
          ) : activeTab === 'submissions' ? (
            // SUBMISSIONS TAB — чем кончилась подача объявления
            //
            // ⚠️ Раздел появился 27.12.2026, и вот почему. Донесения писались с
            // ноября, но СМОТРЕТЬ их было негде: ни экрана, ни выборки — только
            // консоль Firebase. Из-за этого 22 декабря двадцать отказов подряд
            // (HEIC с айфона) пролежали незамеченными, пока их не нашли руками.
            // Диагностика, которую никто не видит, диагностикой не является.
            <div>
              <div className="ml-toolbar">
                <div className="ml-status-filters">
                  <button
                    type="button"
                    className={`ml-filter-btn ${submissionsOnlyErrors ? 'active' : ''}`}
                    onClick={() => setSubmissionsOnlyErrors(true)}
                  >
                    {language === 'en' ? 'Failures' : language === 'ru' ? 'Отказы' : 'Uğursuzluqlar'} ({submissionReports.filter(r => r.outcome === 'error').length})
                  </button>
                  <button
                    type="button"
                    className={`ml-filter-btn ${submissionsOnlyErrors ? '' : 'active'}`}
                    onClick={() => setSubmissionsOnlyErrors(false)}
                  >
                    {language === 'en' ? 'All' : language === 'ru' ? 'Все' : 'Hamısı'} ({submissionReports.length})
                  </button>
                </div>
              </div>

              {/* Отказ чтения показываем, а не прячем: пустой список и «читать
                  не дали» для глаза неразличимы. */}
              {submissionsFailed && (
                <div className="error-message">
                  {language === 'en'
                    ? 'Could not read submission reports.'
                    : language === 'ru'
                      ? 'Не удалось прочитать донесения о подаче.'
                      : 'Göndərmə hesabatlarını oxumaq mümkün olmadı.'}
                </div>
              )}

              {(() => {
                const userById = new Map(allUsers.map(person => [person.id, person]))
                const rows = submissionReports.filter(
                  report => !submissionsOnlyErrors || report.outcome === 'error'
                )

                if (rows.length === 0) return (
                  <div className="moderation-empty card">
                    <p>
                      {language === 'en' ? 'No reports.' : language === 'ru' ? 'Донесений нет.' : 'Hesabat yoxdur.'}
                    </p>
                  </div>
                )

                return (
                  <div className="moderation-list">
                    {rows.map(report => {
                      // Кто подавал. Человек называет код по телефону — значит
                      // обратный звонок должен быть возможен и отсюда.
                      const person = report.uid ? userById.get(report.uid) : undefined
                      const photos = report.photosTotal === undefined
                        ? '—'
                        : `${report.photosDone ?? '?'} / ${report.photosTotal}`
                      const seconds = report.durationMs === undefined
                        ? '—'
                        : `${Math.round(report.durationMs / 1000)} ${language === 'en' ? 's' : language === 'ru' ? 'с' : 'san'}`

                      return (
                        <article key={report.code} className="moderation-comment card">
                          <div className="mb-head">
                            <div className="mb-guest">
                              <strong>{report.code}</strong>
                              <span className="mb-contact">
                                {person
                                  ? [person.name || '—', person.phone, person.email].filter(Boolean).join(' · ')
                                  : report.uid
                                    ? `${language === 'en' ? 'account removed' : language === 'ru' ? 'учётка удалена' : 'hesab silinib'} · ${report.uid}`
                                    : (language === 'en' ? 'not signed in' : language === 'ru' ? 'без входа' : 'girişsiz')}
                              </span>
                            </div>
                            <span className={`mb-status mb-status--${report.outcome === 'error' ? 'rejected' : 'approved'}`}>
                              {report.outcome === 'error'
                                ? (language === 'en' ? 'Failed' : language === 'ru' ? 'Отказ' : 'Uğursuz')
                                : (language === 'en' ? 'Success' : language === 'ru' ? 'Успех' : 'Uğurlu')}
                            </span>
                          </div>

                          <p className="sub-line">
                            {[
                              report.createdAt ? formatDate(report.createdAt) : '—',
                              report.source || '—',
                              report.appVersion ? `v${report.appVersion}` : null,
                              report.platform,
                              report.osVersion
                            ].filter(Boolean).join(' · ')}
                          </p>

                          <p className="sub-line">
                            {language === 'en' ? 'Step' : language === 'ru' ? 'Шаг' : 'Mərhələ'}: {report.step || '—'}
                            {' · '}
                            {language === 'en' ? 'Photos' : language === 'ru' ? 'Снимки' : 'Şəkillər'}: {photos}
                            {' · '}
                            {language === 'en' ? 'Time' : language === 'ru' ? 'Время' : 'Vaxt'}: {seconds}
                            {/* Повторы отправки — тот самый счётчик, по которому
                                видно, помогает ли починка загрузки. Он есть
                                только в сборках приложения с 1.0.18. */}
                            {report.retries !== undefined && (
                              <>
                                {' · '}
                                {language === 'en' ? 'Retries' : language === 'ru' ? 'Повторов' : 'Təkrar'}: {report.retries}
                                {report.retryCode ? ` (${report.retryCode})` : ''}
                              </>
                            )}
                          </p>

                          {report.outcome === 'error' && (
                            <p className="sub-error">
                              <strong>{report.errorCode || report.errorName || '—'}</strong>
                              {report.errorMessage ? ` — ${report.errorMessage}` : ''}
                            </p>
                          )}

                          {report.propertyId && (
                            <p className="sub-line">
                              {language === 'en' ? 'Listing' : language === 'ru' ? 'Объявление' : 'Elan'}: {report.propertyId}
                            </p>
                          )}

                          {report.device && <p className="sub-device">{report.device}</p>}
                        </article>
                      )
                    })}
                  </div>
                )
              })()}
            </div>
          ) : null
          }
          </div>
        </div>

        {/* User Info Popup */}
        {selectedUser && (
          <div className="user-popup-overlay" onClick={() => setSelectedUser(null)}>
            <div className="user-popup" onClick={e => e.stopPropagation()}>
              <button type="button" className="user-popup-close" onClick={() => setSelectedUser(null)}>✕</button>

              <div className="user-popup-avatar">
                {selectedUser.avatar
                  ? <img src={selectedUser.avatar} alt={selectedUser.name} />
                  : (selectedUser.name?.charAt(0) || '?').toUpperCase()}
              </div>

              <div className="user-popup-name">{selectedUser.name || '—'}</div>

              <div className="user-popup-details">
                <div className="user-popup-row">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>
                  </svg>
                  <div>
                    <div className="user-popup-label">Email</div>
                    <span>{selectedUser.email || '—'}</span>
                  </div>
                </div>
                {selectedUser.phone && (
                  <div className="user-popup-row">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.64 3.41 2 2 0 0 1 3.62 1.22h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
                    </svg>
                    <div>
                      <div className="user-popup-label">{language === 'en' ? 'Phone' : language === 'ru' ? 'Телефон' : 'Telefon'}</div>
                      <span>{selectedUser.phone}</span>
                    </div>
                  </div>
                )}
                {selectedUser.createdAt && (
                  <div className="user-popup-row">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
                    </svg>
                    <div>
                      <div className="user-popup-label">{language === 'en' ? 'Registered' : language === 'ru' ? 'Зарегистрирован' : 'Qeydiyyat'}</div>
                      <span>{new Date(selectedUser.createdAt).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-Latn-AZ')}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Блокировка. Кнопка одна и меняется по состоянию: показывать
                  рядом «Заблокировать» и «Разблокировать» значило бы
                  предлагать бессмысленное действие в половине случаев. */}
              <div className="user-popup-actions">
                {selectedUser.blocked ? (
                  <>
                    {selectedUser.blockedReason && (
                      <div className="user-popup-blocked-reason">
                        <div className="user-popup-label">{t.moderation.blockReason}</div>
                        <span>{selectedUser.blockedReason}</span>
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary user-popup-action-btn"
                      onClick={() => { setBlockReason(''); setBlockTarget(selectedUser) }}
                    >
                      {t.moderation.unblockUser}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger user-popup-action-btn"
                    onClick={() => { setBlockReason(''); setBlockTarget(selectedUser) }}
                  >
                    {t.moderation.blockUser}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Блокировка: подтверждение с обязательной причиной. Отдельным окном
            поверх профиля — человека надо выбрать, прочитать, что произойдёт,
            и только потом нажать. */}
        {blockTarget && (
          <div className="moderation-overlay" onClick={() => !isBlocking && setBlockTarget(null)}>
            <div className="moderation-modal" onClick={e => e.stopPropagation()}>
              <h2>{blockTarget.blocked ? t.moderation.unblockTitle : t.moderation.blockTitle}</h2>

              {error && <div className="error-message">{error}</div>}

              <p className="rejection-title">{blockTarget.name || '—'} · {blockTarget.email || '—'}</p>

              <p className="block-modal-hint">
                {blockTarget.blocked ? t.moderation.unblockHint : t.moderation.blockReasonHint}
              </p>

              {!blockTarget.blocked && (
                <>
                  <label htmlFor="block-reason">{t.moderation.blockReason}</label>
                  <textarea
                    id="block-reason"
                    className="rejection-textarea"
                    rows={3}
                    maxLength={500}
                    placeholder={t.moderation.blockReasonPlaceholder}
                    value={blockReason}
                    onChange={e => setBlockReason(e.target.value)}
                    disabled={isBlocking}
                  />
                </>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setBlockTarget(null)}
                  disabled={isBlocking}
                >
                  {t.buttons.cancel}
                </button>
                <button
                  type="button"
                  className={blockTarget.blocked ? 'btn btn-primary' : 'btn btn-danger'}
                  onClick={applyBlock}
                  /* Причина обязательна: её увидит человек, и пустую показывать
                     нечего. Сервер отказывает по той же причине — кнопка лишь
                     не даёт дойти до отказа. */
                  disabled={isBlocking || (!blockTarget.blocked && !blockReason.trim())}
                >
                  {isBlocking && <InlineSpinner label={t.messages.loading} />}
                  {blockTarget.blocked ? t.moderation.confirmUnblock : t.moderation.confirmBlock}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Rejection Modal */}
        {showRejectModal && selectedPropertyForReject && (
          <div className="moderation-overlay" onClick={() => !isRejectingProperty && setShowRejectModal(false)}>
            <div className="moderation-modal" onClick={(e) => e.stopPropagation()}>
              <h2>{language === 'en' ? 'Reject Listing' : language === 'ru' ? 'Отклонить объявление' : 'Elanı Rədd Et'}</h2>
              
              {error && <div className="error-message">{error}</div>}
              
              <p className="rejection-title">{getLocalizedText(selectedPropertyForReject.title)}</p>
              
              <label>{language === 'en' ? 'Rejection Reason:' : language === 'ru' ? 'Причина отказа:' : 'Rədd səbəbi:'}</label>
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={language === 'en' ? 'Enter rejection reason...' : language === 'ru' ? 'Укажите причину отказа...' : 'Rədd səbəbini qeyd edin...'}
                className="rejection-textarea"
                rows={5}
                disabled={isRejectingProperty}
              />
              
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => !isRejectingProperty && setShowRejectModal(false)}
                  disabled={isRejectingProperty}
                >
                  {language === 'en' ? 'Cancel' : language === 'ru' ? 'Отмена' : 'Ləğv Et'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleConfirmRejectProperty}
                  disabled={isRejectingProperty || !rejectReason.trim()}
                  aria-busy={isRejectingProperty}
                >
                  {isRejectingProperty && <InlineSpinner label={t.messages.loading} />}
                  {isRejectingProperty ? t.messages.loading : (language === 'en' ? 'Reject' : language === 'ru' ? 'Отклонить' : 'Rədd Et')}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </>
  )
}
