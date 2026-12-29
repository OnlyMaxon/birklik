import React from 'react'
import { useNavigate } from '@/lib/navigation'
import { useLanguage } from '@/components/providers'
import { useAuth } from '@/components/providers'
import type {Notification, NotificationType} from '@birklik/core/types'
import {getUserNotifications, deleteNotification, markNotificationAsRead, markAllNotificationsAsRead} from '@/services/notifications-service'
import {ListingRowsSkeleton} from '@/components'
import * as logger from '@/services/logger'

const formatRelativeTime = (dateStr: string, language: string): string => {
  const diffMs = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diffMs / 60000)
  const hours = Math.floor(mins / 60)
  const days = Math.floor(hours / 24)
  if (mins < 1) return language === 'en' ? 'Just now' : language === 'ru' ? 'Только что' : 'İndicə'
  if (mins < 60) return language === 'en' ? `${mins}m ago` : language === 'ru' ? `${mins} мин назад` : `${mins} dəq əvvəl`
  if (hours < 24) return language === 'en' ? `${hours}h ago` : language === 'ru' ? `${hours} ч назад` : `${hours} saat əvvəl`
  if (days < 7) return language === 'en' ? `${days}d ago` : language === 'ru' ? `${days} дн назад` : `${days} gün əvvəl`
  return new Date(dateStr).toLocaleDateString(language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-AZ')
}

const NtfIcon = ({ type }: { type: NotificationType }) => {
  const { color, svg } = getIconMeta(type)
  return (
    <div className={`ntf-icon ntf-icon--${color}`}>
      {svg}
    </div>
  )
}

const getIconMeta = (type: NotificationType): { color: string; svg: React.ReactNode } => {
  switch (type) {
    case 'booking':
      return {
        color: 'blue',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
      }
    case 'bookingApproved':
    case 'cancellationApproved':
      return {
        color: 'green',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
      }
    case 'bookingRejected':
    case 'cancellationRejected':
    case 'listingRejected':
      return {
        color: 'red',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
      }
    case 'comment':
      return {
        color: 'green',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
      }
    case 'reply':
      return {
        color: 'blue',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
      }
    case 'favorite':
      return {
        color: 'rose',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
      }
    case 'rating':
      return {
        color: 'amber',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      }
    case 'cancellationRequest':
      return {
        color: 'amber',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      }
    case 'commentReport':
      return {
        color: 'red',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
      }
    case 'premium':
      return {
        color: 'purple',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
      }
    case 'newUser':
      // Человек с плюсом: уведомление не про объявление и не про бронь, а про
      // появление нового человека на площадке.
      return {
        color: 'blue',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>
      }
    // Объявление пришло на проверку — то же дело, что «Люди» у регистрации:
    // модераторская весть, а не весть владельцу. Цвет синий, как у брони: оба
    // означают «пришло новое, разбери».
    case 'listingPending':
      return {
        color: 'blue',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15h6"/></svg>
      }
    case 'invoiceSent':
      return {
        color: 'amber',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
      }
    default:
      return {
        color: 'gray',
        svg: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
      }
  }
}

const renderExtraDetails = (notification: Notification, language: string): React.ReactNode => {
  const n = notification as unknown as Record<string, unknown>
  const fmt = (d: string) => new Date(d).toLocaleDateString(
    language === 'en' ? 'en-GB' : language === 'ru' ? 'ru-RU' : 'az-AZ',
    { day: 'numeric', month: 'long', year: 'numeric' }
  )
  const rows: { label: string; value: string }[] = []

  if (n.checkInDate) rows.push({ label: language === 'en' ? 'Check-in' : language === 'ru' ? 'Заезд' : 'Giriş', value: fmt(n.checkInDate as string) })
  if (n.checkOutDate) rows.push({ label: language === 'en' ? 'Check-out' : language === 'ru' ? 'Выезд' : 'Çıxış', value: fmt(n.checkOutDate as string) })
  if (n.bookerEmail) rows.push({ label: language === 'en' ? 'Email' : 'Email', value: n.bookerEmail as string })
  if (n.bookerPhone) rows.push({ label: language === 'en' ? 'Phone' : language === 'ru' ? 'Телефон' : 'Telefon', value: n.bookerPhone as string })
  if (n.rejectionReason) rows.push({ label: language === 'en' ? 'Reason' : language === 'ru' ? 'Причина' : 'Səbəb', value: n.rejectionReason as string })
  if (n.ratingValue) rows.push({ label: language === 'en' ? 'Rating' : language === 'ru' ? 'Оценка' : 'Reytinq', value: `${n.ratingValue} / 5` })
  if (n.amount && n.currency) rows.push({ label: language === 'en' ? 'Amount' : language === 'ru' ? 'Сумма' : 'Məbləğ', value: `${n.amount} ${n.currency}` })
  if (n.packageTier) rows.push({ label: language === 'en' ? 'Package' : language === 'ru' ? 'Пакет' : 'Paket', value: String(n.packageTier).toUpperCase() })
  if (n.propertyTitle) rows.push({ label: language === 'en' ? 'Property' : language === 'ru' ? 'Объявление' : 'Elan', value: n.propertyTitle as string })
  // Новая регистрация: почта и телефон лежат своими полями, а не в `bookerEmail`
  // — тот принадлежит гостю брони, и класть туда человека, который ничего не
  // бронировал, значило бы соврать про содержимое документа.
  if (n.relatedUserEmail) rows.push({ label: 'Email', value: n.relatedUserEmail as string })
  if (n.relatedUserPhone) rows.push({ label: language === 'en' ? 'Phone' : language === 'ru' ? 'Телефон' : 'Telefon', value: n.relatedUserPhone as string })

  if (!rows.length) return null
  return (
    <div className="ntf-modal-details">
      {rows.map(r => (
        <div key={r.label} className="ntf-modal-detail-row">
          <span className="ntf-modal-detail-label">{r.label}</span>
          <span className="ntf-modal-detail-value">{r.value}</span>
        </div>
      ))}
    </div>
  )
}

const getActionLabel = (type: string, language: string): string | null => {
  switch (type) {
    case 'booking':
    case 'cancellationRequest':
    case 'cancellationApproved':
    case 'cancellationRejected':
    case 'bookingApproved':
    case 'bookingRejected':
      return language === 'en' ? 'View bookings' : language === 'ru' ? 'Посмотреть бронирования' : 'Bronlara bax'
    case 'comment':
    case 'reply':
    case 'favorite':
    case 'rating':
      return language === 'en' ? 'View property' : language === 'ru' ? 'Посмотреть объявление' : 'Elanı gör'
    case 'commentReport':
      return language === 'en' ? 'View reports' : language === 'ru' ? 'Посмотреть жалобы' : 'Şikayətlərə bax'
    case 'newUser':
      return language === 'en' ? 'View people' : language === 'ru' ? 'Посмотреть людей' : 'İstifadəçilərə bax'
    // ⚠️ Без этой ветки кнопка не появилась бы вовсе: `default` отдаёт `null`, и
    // уведомление открывалось бы окошком без единого действия. Так же молча
    // ведёт себя любой вид, забытый в этом разборе.
    case 'listingPending':
      return language === 'en' ? 'View queue' : language === 'ru' ? 'Открыть очередь' : 'Növbəyə bax'
    default:
      return null
  }
}

export const NotificationsTab = React.memo(() => {
  const navigate = useNavigate()
  const { language } = useLanguage()
  const { user } = useAuth()
  const [notifications, setNotifications] = React.useState<Notification[]>([])
  const [isLoading, setIsLoading] = React.useState(true)
  const [selectedNotification, setSelectedNotification] = React.useState<Notification | null>(null)

  React.useEffect(() => {
    const loadNotifications = async () => {
      if (!user?.id) return
      setIsLoading(true)
      try {
        const data = await getUserNotifications(user.id)
        setNotifications(data)
      } catch (error) {
        logger.error('Error loading notifications:', error)
      } finally {
        setIsLoading(false)
      }
    }
    loadNotifications()
  }, [user?.id])

  // Пометка «прочитано» именно помечает. Раньше обе кнопки звали
  // deleteNotification: галочка молча уничтожала уведомление, «Всё прочитано»
  // стирало сразу все непрочитанные, а поле read не выставлялось никогда — из-за
  // этого счётчик в шапке падал только вместе с удалением.
  const handleMarkAsRead = async (notificationId: string) => {
    if (!user?.id) return
    const ok = await markNotificationAsRead(user.id, notificationId)
    if (!ok) return
    setNotifications(prev => prev.map(n => (n.id === notificationId ? {...n, read: true} : n)))
  }

  const handleMarkAllAsRead = async () => {
    if (!user?.id) return
    const unread = notifications.filter(n => !n.read)
    if (unread.length === 0) return

    // Одной отправкой вместо запроса на каждое уведомление — пункт 29 аудита
    // 2026-12-24. Пачка применяется целиком, поэтому и на экране либо всё
    // прочитано, либо ничего: промежуточного состояния больше не бывает.
    const ok = await markAllNotificationsAsRead(user.id, unread.map(n => n.id))
    if (!ok) return
    setNotifications(prev => prev.map(n => (n.read ? n : {...n, read: true})))
  }

  const handleDelete = async (notificationId: string) => {
    if (!user?.id) return
    await deleteNotification(user.id, notificationId)
    setNotifications(prev => prev.filter(n => n.id !== notificationId))
  }

  const handleNotificationClick = (notification: Notification) => {
    setSelectedNotification(notification)
  }

  const handleModalClose = () => setSelectedNotification(null)

  const handleModalAction = async () => {
    if (!selectedNotification || !user?.id) return
    // Переход по уведомлению помечает его прочитанным, а не стирает: человек
    // может захотеть вернуться к нему позже, и удаление здесь было неожиданным.
    if (!selectedNotification.read) {
      const ok = await markNotificationAsRead(user.id, selectedNotification.id)
      if (ok) {
        setNotifications(prev => prev.map(n => (n.id === selectedNotification.id ? {...n, read: true} : n)))
      }
    }
    setSelectedNotification(null)

    const n = selectedNotification as unknown as Record<string, unknown>
    const propertyId = (n?.propertyId as string) || selectedNotification.relatedId

    switch (selectedNotification.type) {
      case 'booking':
      case 'cancellationRequest':
      case 'cancellationApproved':
      case 'cancellationRejected':
      case 'bookingApproved':
      case 'bookingRejected':
        // ⚠️ Копия для модератора ведёт в МОДЕРАТОРКУ: чужой брони в его
        // собственных нет, и он попал бы на пустой список. Признак ставит
        // рассылка `onBookingCreated` в функциях.
        navigate(
          selectedNotification.forModerator
            ? '/dashboard/review?tab=bookings'
            : '/dashboard?tab=bookings&subtab=requests'
        )
        break
      case 'comment':
      case 'reply':
      case 'favorite':
      case 'rating':
        if (propertyId) navigate(`/property/${propertyId}`)
        break
      case 'commentReport':
        navigate('/dashboard/review?tab=reports')
        break
      // Новая регистрация — в «Люди» модераторки. Объявления у неё нет вовсе:
      // человек только завёл учётную запись и ещё ничего не подал. Уведомление
      // приходит ТОЛЬКО модераторам, посторонних этот переход не касается.
      case 'newUser':
        navigate('/dashboard/review?tab=people')
        break
      // Объявление на проверку — в очередь модерации. ⚠️ Идентификатор лежит в
      // `listingId`, а НЕ в `propertyId`: см. шапку `listing-pending.ts` в
      // функциях. Переход не на само объявление намеренно — разбирают его в
      // очереди, и только там есть «одобрить» и «отклонить».
      case 'listingPending':
        navigate('/dashboard/review?tab=posts')
        break
      default:
        break
    }
  }

  if (isLoading) {
    const loadingTitle = language === 'en' ? 'Notifications' : language === 'ru' ? 'Уведомления' : 'Bildirişlər'
    return <div className="tab-content"><div className="ntf-header"><h3 className="ntf-header-title">{loadingTitle}</h3></div><ListingRowsSkeleton /></div>
  }

  const unreadCount = notifications.filter(n => !n.read).length

  const title = language === 'en' ? 'Notifications' : language === 'ru' ? 'Уведомления' : 'Bildirişlər'
  const markAllLabel = language === 'en' ? 'Mark all read' : language === 'ru' ? 'Всё прочитано' : 'Hamısını oxu'
  const fromLabel = language === 'en' ? 'From' : language === 'ru' ? 'От' : 'Göndərən'
  const markReadTitle = language === 'en' ? 'Mark as read' : language === 'ru' ? 'Отметить прочитанным' : 'Oxundu kimi işarələ'
  const deleteTitle = language === 'en' ? 'Delete' : language === 'ru' ? 'Удалить' : 'Sil'
  const emptyText = language === 'en' ? 'No notifications yet' : language === 'ru' ? 'Уведомлений нет' : 'Bildiriş yoxdur'

  const closeLabel = language === 'en' ? 'Close' : language === 'ru' ? 'Закрыть' : 'Bağla'
  const actionLabel = selectedNotification ? getActionLabel(selectedNotification.type, language) : null

  return (
    <div className="tab-content">
      <div className="ntf-header">
        <h3 className="ntf-header-title">
          {title}
          {unreadCount > 0 && <span className="ntf-unread-badge">{unreadCount}</span>}
        </h3>
        {unreadCount > 0 && (
          <button onClick={handleMarkAllAsRead} className="ntf-mark-all-btn">
            {markAllLabel}
          </button>
        )}
      </div>

      {notifications.length === 0 ? (
        <div className="ntf-empty">
          <div className="ntf-empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
            </svg>
          </div>
          <p className="ntf-empty-text">{emptyText}</p>
        </div>
      ) : (
        <div className="notifications-list">
          {notifications.map(notification => (
            <div
              key={notification.id}
              className={[
                'notification-item',
                notification.read ? 'read' : 'unread',
                `type-${notification.type}`
              ].join(' ')}
              onClick={() => handleNotificationClick(notification)}
            >
              {!notification.read && <span className="ntf-dot" />}
              <NtfIcon type={notification.type} />
              <div className="notification-content">
                <p className="notification-title">{notification.title}</p>
                <p className="notification-message">{notification.message}</p>
                <div className="notification-meta">
                  {notification.relatedUserName && (
                    <>
                      <span className="notification-user">{fromLabel}: {notification.relatedUserName}</span>
                      <span className="ntf-sep">·</span>
                    </>
                  )}
                  <span className="notification-time">{formatRelativeTime(notification.createdAt, language)}</span>
                </div>
              </div>
              <div className="notification-actions" onClick={e => e.stopPropagation()}>
                {!notification.read && (
                  <button onClick={() => handleMarkAsRead(notification.id)} className="btn-mark-read" title={markReadTitle}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  </button>
                )}
                <button onClick={() => handleDelete(notification.id)} className="btn-delete" title={deleteTitle}>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {selectedNotification && (
        <div className="ntf-modal-overlay" onClick={handleModalClose}>
          <div className="ntf-modal" onClick={e => e.stopPropagation()}>
            <div className={`ntf-modal-header type-${selectedNotification.type}`}>
              <NtfIcon type={selectedNotification.type} />
              <p className="ntf-modal-title">{selectedNotification.title}</p>
              <button className="ntf-modal-close" onClick={handleModalClose} aria-label={closeLabel}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <div className="ntf-modal-body">
              <p className="ntf-modal-message">{selectedNotification.message}</p>
              {renderExtraDetails(selectedNotification, language)}
              <div className="ntf-modal-meta">
                {selectedNotification.relatedUserName && (
                  <span className="notification-user">{fromLabel}: {selectedNotification.relatedUserName}</span>
                )}
                <span className="notification-time">{formatRelativeTime(selectedNotification.createdAt, language)}</span>
              </div>
            </div>
            <div className="ntf-modal-footer">
              <button className="ntf-modal-btn-close" onClick={handleModalClose}>{closeLabel}</button>
              {actionLabel && (
                <button className="ntf-modal-btn-action" onClick={handleModalAction}>{actionLabel}</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
})
