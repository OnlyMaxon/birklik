// ⚠️⚠️ ПОРОЖДАЁМЫЙ ФАЙЛ. Руками не править — правки затрёт сборка.
//
// Подлинник: core/src/types/translations.ts
// Переносит: firebase-functions/scripts/sync-core.mjs (зовётся из `pnpm build`)
//
// Функции разворачиваются отдельным пакетом, ядра в нём нет, и ввезти
// `@birklik/core` они не могут. Раньше эти правила переписывались здесь руками
// и расходились с подлинником — так уборка снесла 49 живых фотографий
// 2026-08-09. Теперь копия порождается, и разойтись ей не с чем.

import type {NotificationType} from './notifications'

export type Language = 'az' | 'en' | 'ru'

export interface Translations {
  site: {
    name: string
    tagline: string
    /** Описание сайта для мета-тега и разметки — на языке посетителя. */
    description: string
  }
  nav: {
    home: string
    search: string
    login: string
    register: string
    dashboard: string
    logout: string
    myListings: string
    addListing: string
  }
  search: {
    placeholder: string
    button: string
    filters: string
    priceRange: string
    rooms: string
    pool: string
    propertyType: string
    district: string
    minPrice: string
    maxPrice: string
    any: string
    yes: string
    no: string
    clearFilters: string
    whereGoing: string
    when: string
    selectDates: string
    selectedDates: string
    selectCheckout: string
    guests: string
    min: string
    max: string
    clear: string
    showFilters: string
    filterLabel: string
    confirmBtn: string
    cancelBtn: string
    moreFilters: string
    near: string
    city: string
    /** Подписи переключателя вида списка: две карточки в ряду или одна. */
    compactView: string
    normalView: string
  }
  property: {
    perNight: string
    perWeek: string
    perMonth: string
    rooms: string
    guests: string
    description: string
    amenities: string
    location: string
    contact: string
    book: string
    gallery: string
    address: string
    /** Шапка окна метки на карте объявления. */
    openInMaps: string
    /** Третья кнопка маршрута на Android: системный выбор приложения карт. */
    otherMapApp: string
    area: string
    sqm: string
    bookingRequest: string
    bookingSending: string
    bookingSent: string
    bookingError: string
    bookingConflict: string
    /**
     * Отказы брони, появившиеся 27.12.2026 вместе с переездом на сервер.
     * Отдельными текстами, а не одним общим: человек должен понимать, что
     * поправить — срок, даты или ждать ответа владельца.
     */
    bookingTooLong: string
    bookingPastDates: string
    bookingNotAvailable: string
    bookingTooManyPending: string
    bookingConflictInfo: string
    errorSignInBook: string
    errorSelectDates: string
    rateProperty: string
    signInRate: string
    onlyRateBooked: string
    rateError: string
    rateSaved: string
    comments: string
    addComment: string
    postComment: string
    noComments: string
    replyTo: string
    reply: string
    writeReply: string
    replies: string
    reviewCount: string
    reviewsCount: string
    notRated: string
    star: string
    views: string
    availability: string
    currentlyAvailable: string
    temporaryOccupied: string
    availableFrom: string
    busyFrom: string
    busyUntil: string
    checkIn: string
    checkOut: string
    city: string
    premiumDaysRemaining: string
    signInBookmark: string
    bookmarkAdded: string
    signInComment: string
    signInBook: string
    cannotSelectPastDates: string
    dateNotAvailable: string
    bookingAddedToCabinet: string
    availableForBooking: string
    temporarilyOccupied: string
    availableAgainFrom: string
    weekDayLabels: string[]
    signInToBookmark: string
    premiumRemainingDays: string
    near: string
    more: string
    contactAfterBooking: string
    bookingButton: string
    sendRequest: string
    post: string
    report: string
    replyCount: string
    replyingTo: string
    writeReplyPlaceholder: string
    similarListings: string
    publishedOn: string
  }
  amenities: {
    pool: string
    parking: string
    wifi: string
    ac: string
    kitchen: string
    tv: string
    washer: string
    garden: string
    bbq: string
    security: string
    beach: string
    gym: string
    // Additional amenities
    sauna: string
    kidsZone: string
    playstation: string
    billiard: string
    tennis: string
    boardGames: string
    samovar: string
    gazebo: string
    garage: string
    // Nearby places
    mountains: string
    forest: string
    sea: string
    riverLake: string
    resortCenters: string
    restaurant: string
    park: string
    // Property features
    gardenView: string
    cityView: string
  }
  propertyTypes: {
    villa: string
    apartment: string
    house: string
    cottage: string
    penthouse: string
    aframe: string
    sanatorium: string
    recreation: string
  }
  districts: {
    mardakan: string
    novkhani: string
    buzovna: string
    bilgah: string
    zagulba: string
    pirshagi: string
    shuvalan: string
    baku: string
    nabran: string
    gabala: string
  }
  auth: {
    login: string
    register: string
    email: string
    password: string
    confirmPassword: string
    fullName: string
    phone: string
    rememberMe: string
    forgotPassword: string
    noAccount: string
    hasAccount: string
    /**
     * Согласие с пользовательским соглашением при регистрации. Разбито надвое,
     * потому что вторая часть — ссылка на сам документ.
     *
     * На сайте эти строки вшиты прямо в компонент формы, минуя словари.
     * Формулировки перенесены оттуда дословно, чтобы приложение и сайт
     * говорили одинаково.
     */
    agreeToTermsPrefix: string
    agreeToTermsLink: string
    agreeToTermsRequired: string
    loginSuccess: string
    registerSuccess: string
    resetPassword: string
    resetLinkSent: string
    /**
     * Подсказка про папку «Спам» после отправки ссылки.
     *
     * ⚠️ Нужна потому, что `senderDomain` у писем не задан и они уходят со
     * служебного адреса Firebase — такие часто отправляются в спам.
     */
    resetCheckSpam: string
    verifyEmailTitle: string
    verifyEmailBody: string
    verifyEmailResend: string
    verifyEmailSent: string
    verifyEmailCheck: string
  }
  dashboard: {
    welcome: string
    myListings: string
    addListing: string
    profile: string
    settings: string
    noListings: string
    listingAdded: string
    edit: string
    delete: string
    active: string
    pending: string
    editListing: string
    viewBookings: string
    viewComments: string
    premiumStatus: string
    activeListing: string
    inactiveListing: string
    planExpires: string
    favorites: string
    bookings: string
    notifications: string
    moderation: string
    startDate: string
    endDate: string
    setNonActive: string
    setInactive: string
    profilePhoto: string
    choosePhoto: string
    remove: string
    near: string
    clear: string
    more: string
    enterAddressForSearch: string
    addressNotFound: string
    invalidCoordinates: string
    locationSearchFailed: string
    signInToAddListing: string
    fullNameRequired: string
    profileUpdateFailed: string
    profileUpdated: string
    premiumExtended: string
    premiumExtendedAlert: string
    failedToExtendPremium: string
    selectBothDates: string
    startBeforeEnd: string
    selectListingPlan: string
    required: string
    locationHiddenStandard: string
    searchAddressPlaceholder: string
    findOnMap: string
    dragDropOrClick: string
    filesSelected: string
    bookingStatus: string
    bookingWaiting: string
    bookingApproved: string
    bookingRejected: string
    bookingAccept: string
    bookingReject: string
    bookingCancel: string
    bookingGuest: string
    bookingDates: string
    bookingNights: string
    bookingTotal: string
    bookingPhone: string
    bookingEmail: string
    bookingNoBookings: string
    bookingMyBookings: string
    bookmarkProperties: string
    vipListing: string
    premiumListing: string
    city: string
    selectCity: string
    bookingRequests: string
  }
  form: {
    title: string
    description: string
    price: string
    address: string
    rooms: string
    minGuests: string
    maxGuests: string
    area: string
    photos: string
    selectType: string
    selectDistrict: string
    selectAmenities: string
    submit: string
    cancel: string
    required: string
  }
  footer: {
    about: string
    contact: string
    terms: string
    privacy: string
    userAgreement: string
    copyright: string
    builtBy: string
    whatWeDo: string
    ourApps: string
    downloadOn: string
    getItOn: string
    taxNumber: string
    /**
     * Юрлицо площадки и его адрес по регистрации — строкой в подвале.
     *
     * ⚠️ Это НЕ адрес из `pages.contact`: там контактный адрес офиса в Баку, а
     * здесь юридический, по которому зарегистрировано общество. Разные адреса на
     * одном сайте — норма, но путать их нельзя.
     */
    legalName: string
    legalAddress: string
  }
  // Посадочные страницы регионов. {city} и {count} подставляет next-intl,
  // поэтому в готовом тексте фигурных скобок остаться не должно.
  landing: {
    title: string
    description: string
    heading: string
    found: string
    otherRegions: string
    allListings: string
  }
  messages: {
    contactSuccess: string
    noResults: string
    loading: string
    error: string
    bookingError: string
    ratingError: string
    errorUpdatingFavorites: string
    listingSaved: string
    profileUpdated: string
    profileUpdateFailed: string
  }
  hero: {
    title: string
    subtitle: string
    tagline: string
    /** Заголовок первого уровня главной. Единственный h1 на странице. */
    headline: string
  }
  pricing: {
    /** Подпись под ценой в приложении: чем именно спишет магазин. */
    storeCharge: string
    free: string
    standard: string
    premium: string
    vip: string
    freeDesc: string
    standardDesc: string
    premiumDesc: string
    vipDesc: string
    perMonth: string
    plans: string
    selectDuration: string
    days14: string
    days30: string
    vipFeatures: string
    vipDisplays: string
    premiumFeatures: string
    premiumDisplays: string
    /**
     * Что даёт тариф — построчно, как в сетке тарифов на сайте.
     *
     * ⚠️ Короткие `vipFeatures` и `premiumFeatures` выше этого НЕ заменяют:
     * они одной строкой и живут в других местах. Здесь полный перечень, тот
     * самый, который человек видит перед оплатой, — и он один на сайт и
     * приложение, чтобы обещание было одно.
     */
    features: {
      standard: string[]
      vip: string[]
      premium: string[]
    }
  }
  /**
   * Покупка тарифа в приложении через магазин.
   *
   * Названия тарифов, сроки и перечни возможностей не дублируются — они уже
   * лежат в `pricing`. Здесь только то, чего на сайте нет: сама покупка.
   * Цен тоже нет: их задаёт магазин своими ценовыми уровнями, и приложение
   * показывает то, что вернул Google.
   */
  promote: {
    title: string
    subtitle: string
    buy: string
    checking: string
    /** Содержит {date}. */
    success: string
    failed: string
    unavailable: string
    pendingFound: string
    /** Содержит {date}. */
    activeUntil: string
    /** Подписи ступеней: повысить — с обычного, продлить — с действующего. */
    upgradeVip: string
    upgradePremium: string
    extendVip: string
    extendPremium: string
    planBenefits: string
    /** Тариф не куплен или истёк. */
    currentStandard: string
    /** Продление: дни прибавляются к остатку. */
    addDaysNote: string
    /** Переход с VIP на Premium: остаток VIP не переносится. */
    replaceNote: string
    /** Почему Premium-объявлению не предлагают VIP. */
    vipNotOffered: string
    doneVip: string
    donePremium: string
    /** Содержит {date}. */
    doneUntil: string
    backToListing: string
    selected: string
  }
  /**
   * Подъём объявления в выдаче. Отдельно от `promote`: там платные ступени —
   * VIP и Premium, — а подъём полосу не меняет и продаётся сам по себе.
   */
  boost: {
    /** Подпись кнопки на странице объявления. */
    button: string
    title: string
    subtitle: string
    /** Пакет на один подъём — без числа, иначе «1 раз» звучит как «1 разов». */
    packageOne: string
    /** Содержит {count}. */
    packageMany: string
    /** Что получает покупатель пакета. Содержит {count}. */
    perDay: string
    /** То же про одиночный подъём. */
    oneDay: string
    /** Содержит {count}. */
    remaining: string
    /** Содержит {date}. */
    nextAt: string
    /** Подъём действует прямо сейчас. */
    activeNow: string
    done: string
    doneOne: string
    /** Содержит {count}. */
    doneMany: string
    /** Почему подъём не предлагают VIP и Premium. */
    notForPaid: string
    /** Повторная покупка прибавляет подъёмы к остатку. */
    addNote: string
    /** Заголовок схемы полос: Premium, VIP, обычные. */
    bandsTitle: string
    /** Подпись объявления покупателя на схеме. */
    bandYours: string
    /** Подпись остальных обычных объявлений на схеме. */
    bandOther: string
    howTitle: string
    how1: string
    how2: string
    how3: string
    pickTitle: string
    /** Цена одного подъёма в пакете. Содержит {price}. */
    perBoost: string
    /** Метка самого выгодного пакета. */
    best: string
    /**
     * Почему подъём недоступен снятому с витрины объявлению. Сервер отказывает
     * такому платежу до списания денег (`initiatePayment`), и экран обязан
     * сказать то же самое заранее.
     */
    notOnDisplay: string
  }
  /**
   * Универсальное окно итога: что случилось после действия, которое могло не
   * получиться. Отдельно от `messages`: там короткие строки для подсказок, а
   * здесь заголовок, объяснение и выход на поддержку.
   *
   * Шаги (`step*`) — подписи к полосе загрузки при подаче объявления. Они
   * настоящие: показывается то, что происходит в эту секунду, а не бегунок
   * ради вида.
   */
  dialog: {
    moderationTitle: string
    moderationBody: string
    moderationNote: string
    errorTitle: string
    /** Причина неизвестна. ⚠️ Про интернет здесь НЕ говорится — см. `errorNetwork`. */
    errorBody: string
    /** Человек выходил из приложения, пока наносился водяной знак. */
    errorLeftApp: string
    errorSignedOut: string
    errorPhoto: string
    errorNetwork: string
    /** Отказ базы: правила или App Check. Снаружи они неотличимы. */
    errorRights: string
    /** `Код ошибки: {code}` — его человек называет по телефону. */
    errorCode: string
    errorNote: string
    retry: string
    supportTitle: string
    supportCall: string
    supportMail: string
    toListings: string
    stepLocation: string
    /** Содержит {done} и {total}. */
    stepPhotos: string
    stepSaving: string
    /**
     * Пока открывается окно магазина. Дальше, на проверке чека, подпись берётся
     * из `promote.checking` — это та же проверка, и своего текста ей не надо.
     */
    stepPayment: string
  }
  validation: {
    emailInvalid: string
    phoneRequired: string
    photoLimit: string
    descriptionTooLong: string
    addressRequired: string
    typeRequired: string
    districtRequired: string
    priceRequired: string
    roomsRequired: string
  }
  pricing_info: {
    free_features: string
    standard_features: string
    premium_features: string
    vip_features: string
  }
  support: {
    waitingForReview: string
    listed: string
    contactSupport: string
  }
  home: {
    showMap: string
    hideMap: string
    plansTitle: string
    plansSubtitle: string
    plansNote: string
    ctaTitle: string
    ctaSubtitle: string
  }
  errors: {
    /**
     * Отказ действием заблокированному. Короткий: подробности и причина лежат
     * в полосе кабинета (`blocked`), а это — текст всплывающего сообщения.
     */
    blocked: string
    /**
     * Отзывы упёрлись в предел. Два отдельных текста, а не один общий: «у
     * объявления кончилось место» и «вы уже написали достаточно» — это разные
     * вещи для человека, и второе он может исправить сам.
     *
     * Предел существует не против спама, а против предела Firestore в 1 МиБ:
     * отзывы лежат массивом внутри объявления, и переполненный документ
     * перестаёт принимать записи вообще — вплоть до выдачи оплаченного тарифа.
     */
    commentsFull: string
    commentLimitUser: string
    /** Отказ без известной причины. Лучше, чем молча не сработавшая кнопка. */
    commentFailed: string
    addressForSearch: string
    addressNotFound: string
    invalidCoordinates: string
    locationSearchFailed: string
    pleaseSignIn: string
    pleaseSignInBookmark: string
    pleaseSignInBook: string
    pleaseSignInComment: string
    pleaseSignInReport: string
    enterTitle: string
    selectPropertyType: string
    selectCity: string
    selectDistrict: string
    createListingFailed: string
    updateProfileFailed: string
    updateProfileSuccess: string
    premiumExtendedSuccess: string
    sessionExpired: string
    accountIssue: string
    errorUpdatingFavorites: string
    errorMakingBooking: string
    errorBadRequest: string
    errorUnauthorized: string
    errorNotFound: string
    errorTooManyRequests: string
    errorServer: string
    networkError: string
    securityValidationFailed: string
  }
  buttons: {
    cancel: string
    delete: string
    edit: string
    save: string
    close: string
    next: string
    back: string
    more: string
    less: string
    clear: string
    search: string
    filter: string
    /** Кнопка отправки — окно сброса пароля. */
    send: string
    reset: string
    login: string
    register: string
    logout: string
    bookmark: string
    share: string
    report: string
    reply: string
    approve: string
    reject: string
    markAllAsRead: string
    findOnMap: string
    uploadPhotos: string
    selectDates: string
    confirmBooking: string
    checkIn: string
    checkOut: string
    extendPremium: string
    upgradePlan: string
    createListing: string
    browseListings: string
    moveUp: string
    moveDown: string
    copy: string
    yes: string
    no: string
    show: string
    hide: string
  }
  common: {
    night: string
    nights: string
    week: string
    weeks: string
    month: string
    months: string
    day: string
    days: string
    room: string
    rooms: string
    guest: string
    guests: string
    reply: string
    replies: string
    views: string
    likes: string
    reviews: string
    locationHidden: string
    dragDropUpload: string
    maxImages: string
    maxWords: string
    minPhotos: string
    selectDateRange: string
    startBeforeEnd: string
    bookingConfirmed: string
    bookingPending: string
    bookingCancelled: string
    commentApproved: string
    commentRejected: string
    alreadyReported: string
    reportedSuccess: string
  }
  notifications: {
    favoriteAdded: string
    favoriteRemoved: string
    bookingCreated: string
    bookingCancelled: string
    commentPosted: string
    commentReply: string
    newBooking: string
    newComment: string
    listingApproved: string
    listingRejected: string
    premiumExpiring: string
    linkCopied: string
    failedToCopyLink: string
    selectReason: string
    reportedSuccess: string
    empty: string
    /**
     * Заголовок карточки по виду уведомления.
     *
     * ⚠️ Берётся вместо `title` из документа: тот пишется сервером
     * по-английски и языка читателя не знает. Ключи перечисляет
     * `NotificationType`, поэтому забытый вид поймает проверка типов, а не
     * человек, увидевший пустую карточку.
     */
    titles: Record<NotificationType, string>
  }
  filters: {
    moreFilters: string
    nearbyPlaces: string
    city: string
    district: string
    priceRange: string
    sortBy: string
    near: string
    removeFilter: string
    resetAdvanced: string
  }
  booking: {
    nights: string
    confirmed: string
    total: string
    perNight: string
    selectCheckIn: string
    selectCheckOut: string
    selectDates: string
    checkIn: string
    checkOut: string
    bookingFee: string
  }
  comments: {
    leaveComment: string
    submitComment: string
    yourComment: string
    reportComment: string
    reportReason: string
    spam: string
    inappropriate: string
    offensive: string
    misleading: string
    other: string
    additionalDetails: string
    reason: string
  }
  moderation: {
    pending: string
    approved: string
    rejected: string
    moderateComments: string
    moderateListings: string
    viewReports: string
    review: string
    rejectListing: string
    rejectWithReason: string
    rejectionReason: string
    rejectionReasonPlaceholder: string
    sendInvoice: string
    confirmRejection: string
    rejectionReasonHint: string
    listingReviewPage: string
    backButton: string
    packageLabel: string
    /**
     * Раздел модераторки со ВСЕМИ объявлениями — в любом статусе, включая
     * снятые и черновики. На сайте подпись была вшита прямо в компонент, мимо
     * словарей; перенесена оттуда дословно.
     */
    allListings: string
    searchListings: string
    /**
     * Отбор и порядок в списке всех объявлений. Подписи тоже были вшиты в
     * компонент на сайте — перенесены дословно.
     */
    filterAll: string
    filterActive: string
    filterPending: string
    filterHidden: string
    filterDrafts: string
    /**
     * Фильтр раздела «Люди»: все или только заблокированные.
     *
     * ⚠️ Отдельная подпись, а не `blockedBadge`: та — пометка на человеке
     * («Заблокирован»), и в роли названия фильтра читалась бы как ярлык
     * самого фильтра, а не как «показать заблокированных».
     */
    filterBlocked: string
    sortNewest: string
    sortOldest: string
    /** Единица для кнопок быстрого продления тарифа: «+14 дней». */
    renewDays: string
    /**
     * Подпись раздела «Люди» в модераторке.
     *
     * На сайте она вшита в компонент тернарником по языку, как и соседние
     * закладки, — а приложению нужен словарь. Переписывать сайт ради одной
     * подписи из шести значило бы оставить файл в двух стилях сразу.
     */
    peopleTab: string
    /**
     * Блокировка человека модератором — кнопки и окно подтверждения.
     *
     * Лежит в `moderation`, а не рядом с текстами для самого заблокированного
     * (раздел `blocked`): это видит модератор, а то — человек. Разные читатели
     * и разный тон.
     */
    blockUser: string
    unblockUser: string
    blockedBadge: string
    blockTitle: string
    blockReason: string
    blockReasonPlaceholder: string
    /** Что именно произойдёт. Модератор обязан это прочитать до нажатия. */
    blockReasonHint: string
    confirmBlock: string
    unblockTitle: string
    /** ⚠️ Обещает вернуть только снятое блокировкой — так и работает. */
    unblockHint: string
    confirmUnblock: string
    blockFailed: string
    blockedSince: string
    blockedByLabel: string
    /** Метка в списке объявлений: это снято блокировкой, а не владельцем. */
    hiddenByBlockBadge: string
    /**
     * Поиск в разделе «Люди».
     *
     * ⚠️ Заведён потому, что приложение показывало здесь `search.placeholder` —
     * подпись от поиска ЖИЛЬЯ: «Введите местность, район или адрес». Над
     * списком людей это читается как поломка, и владелец так её и прочитал
     * 2026-11-12.
     */
    searchPeople: string
    /**
     * Пусто в «Людях» при фильтре «Заблокированные».
     *
     * ⚠️ Прежняя соседка `peopleHint` снята 2026-12-02 вместе с правилом, о
     * котором говорила: раздел показывал без поиска ТОЛЬКО заблокированных, и
     * владелец прочитал это как поломку — список людей обязан быть списком.
     */
    peopleNoneBlocked: string
    /**
     * Выборка раздела не удалась.
     *
     * ⚠️ До 2026-11-12 отказ любой из шести выборок модераторки глотался
     * молча (`Promise.allSettled` без разбора причин), и «нет права читать»
     * выглядело точно так же, как «ничего нет».
     */
    loadFailed: string
    /**
     * Пометка в списке «Люди»: почта не подтверждена.
     *
     * ⚠️ Показывается ТОЛЬКО неподтверждённым, зелёной «подтверждён» нет
     * намеренно. Из 296 учётных записей подтверждены 199 — пометка на каждой
     * второй строке перестала бы читаться как пометка. Модератору нужно
     * заметить исключение, а не убедиться в норме.
     *
     * ⚠️ Признак НЕ хранится в базе и не копируется в профиль: его знает сама
     * Firebase Auth, у всех учёток до единой. Отдаёт его адрес
     * `/api/moderation/email-verified` на сайте.
     */
    emailUnverifiedBadge: string
    /**
     * Проверка почты не загрузилась.
     *
     * ⚠️ Обязательна, и это не перестраховка. Пометка стоит только у
     * неподтверждённых — значит её ОТСУТСТВИЕ читается как «подтверждён». Если
     * ответа не пришло вовсе, список молча показал бы всех подтверждёнными,
     * то есть соврал бы в самую удобную сторону. Отдельная подпись отличает
     * «проверено, всё хорошо» от «не проверено».
     *
     * ⚠️ Не `loadFailed`: та — про раздел целиком, а здесь раздел загружен и
     * работает, не доехала только проверка почты.
     */
    emailCheckFailed: string
    /**
     * Выручка площадки по месяцам — вкладка модераторки.
     *
     * Считает её сервер по журналу платежей, в коллекцию `revenue/{YYYY-MM}`.
     * Подписи общие для сайта и приложения: вкладка одинаковая в обоих.
     */
    revenueTab: string
    revenueTotal: string
    revenuePurchases: string
    revenueByStore: string
    revenueByProduct: string
    /** Названия касс. «Карта на сайте» — это Azericard, но так его зовут люди. */
    providerAzericard: string
    providerAppStore: string
    providerGooglePlay: string
    revenueTier: string
    revenueBoost: string
    revenueRefunded: string
    revenueNet: string
    /**
     * ⚠️ Обязательная оговорка под итогом: числа БРУТТО. Apple и Google
     * удерживают свою долю, и владелец, сверяя итог с поступлением на счёт,
     * обязан знать, почему они не сходятся.
     */
    revenueGrossNote: string
    /** Содержит {count}. Сколько покупок посчитано по прейскуранту, а не по чеку. */
    revenueEstimatedNote: string
    /** Содержит {count}. Покупки в валюте без курса — в итог манатами не вошли. */
    revenueUnconvertedNote: string
    /** Содержит {count}. Покупки, у которых суммы нет вовсе. */
    revenueMissingNote: string
    revenueEmpty: string
    revenueRate: string
    /**
     * Вкладка «Отчёты» в модераторке сайта.
     *
     * ⚠️ Подписи заведены на все три языка, но вкладки в ПРИЛОЖЕНИИ пока нет:
     * этот круг правок владелец ограничил сайтом. Ключи лежат в общем словаре
     * заранее — чтобы, когда вкладка появится и там, не заводить их второй раз
     * и не разойтись в словах.
     */
    reportsTab: string
    reportsMonth: string
    reportsSummary: string
    reportsNewUsers: string
    reportsBookings: string
    reportsNewListings: string
    reportsPayments: string
    reportsPrint: string
    reportsExcel: string
    reportsEmpty: string
    reportsNoData: string
    /**
     * Содержит {count}. Сколько записей лежит без даты.
     *
     * ⚠️ Оговорка обязательная: такие записи не попадают ни в один месяц, и без
     * неё сумма месяцев молча не сошлась бы с общим числом людей или объявлений.
     */
    reportsNoDateNote: string
    reportsGeneratedAt: string
    /** Первый столбец листа оплат: там не имена, а статьи — магазин, тариф, подъём. */
    reportsColItem: string
    reportsColName: string
    reportsColContacts: string
    reportsColDate: string
    reportsColListing: string
    reportsColGuest: string
    /** Заезд и выезд ОТДЕЛЬНЫМИ столбцами — только в выгрузке Excel, где это настоящие даты. */
    reportsColCheckIn: string
    reportsColCheckOut: string
    reportsColStay: string
    reportsColNights: string
    reportsColSum: string
    reportsColStatus: string
    reportsColOwner: string
    reportsColTier: string
    reportsTierStandard: string
    reportsTierVip: string
    reportsTierPremium: string
    reportsBlocked: string
    /** Подсказка над плитками отчёта: карточка — это фильтр, а не просто число. */
    reportsFilterHint: string
    /** Снять выбранную плитку и показать все разделы разом. */
    reportsFilterAll: string
  }
  /**
   * Что видит сам заблокированный человек — полоса в кабинете.
   *
   * Отдельным разделом верхнего уровня, а не внутри `dashboard`: полоса нужна
   * и на сайте, и в приложении, и показывается она не только в кабинете.
   */
  blocked: {
    title: string
    body: string
    reasonLabel: string
    listingsHidden: string
    contact: string
  }
  calendar: {
    days: {
      sun: string
      mon: string
      tue: string
      wed: string
      thu: string
      fri: string
      sat: string
    }
    months: {
      jan: string
      feb: string
      mar: string
      apr: string
      may: string
      jun: string
      jul: string
      aug: string
      sep: string
      oct: string
      nov: string
      dec: string
    }
  }
  pages: {
    about: {
      title: string
      sections: Array<{
        title: string
        content: string
        isList?: boolean
      }>
    }
    contact: {
      title: string
      intro: string
      phone: string
      email: string
      address: string
      phoneNumber: string
      emailAddress: string
      addressValue: string
      socialNetworks: string
      facebook: string
      instagram: string
      closing: string
    }
    terms: {
      title: string
      lastUpdated: string
      sections: Array<{
        /** Нумерованные пункты документа. Вступительный раздел номера не имеет. */
        number?: string
        title: string
        content: string
      }>
    }
    privacy: {
      title: string
      sections: Array<{
        /** Нумерованные пункты документа. Вступительный раздел номера не имеет. */
        number?: string
        title: string
        content: string
        isList?: boolean
      }>
    }
    userAgreement: {
      title: string
      lastUpdated?: string
      sections: Array<{
        /** Нумерованные пункты документа. Вступительный раздел номера не имеет. */
        number?: string
        title: string
        content: string
      }>
    }
    /**
     * Удаление аккаунта. Не «страница» в том же смысле, что остальные здесь:
     * строки нужны и вебу, и приложению — Google требует и общедоступный адрес,
     * и кнопку внутри приложения. Поэтому плоский набор, а не sections.
     */
    accountDeletion: {
      title: string
      intro: string
      whatTitle: string
      items: string[]
      paymentsNote: string
      bookingsNote: string
      warning: string
      signedInAs: string
      notSignedIn: string
      goToLogin: string
      passwordLabel: string
      deleteButton: string
      deleting: string
      doneTitle: string
      doneText: string
      wrongPassword: string
      failed: string
      contactNote: string
    }
  }
  listing: {
    createTitle: string
    selectType: string
    selectCity: string
    selectDistrictMetro: string
    selectDistrict: string
    /** Подписи переключателя «Районы / Метро» в выборе места — см. CityLocationPicker. */
    districtsTab: string
    metroTab: string
    enterPrice: string
    enterRooms: string
    maxImagesStandard: string
    maxImagesPremium: string
    minPhotos: string
    maxWordsStandard: string
    setLocationMap: string
    locationHidden: string
    searchAddressPlaceholder: string
    findOnMap: string
    selectPlan: string
    required: string
    newBooking: string
    newComment: string
    createdFailed: string
    /**
     * Почему снимок не приняли. Три отдельных ключа, а не один общий: человек
     * должен узнать ПРИЧИНУ — формат, вес или имя файла. Общее «не удалось
     * создать объявление» 22.12.2026 отправило человека на двадцать попыток
     * подряд, потому что он не знал, что отвергнут HEIC с айфона.
     * `{files}` подставляется перечнем имён: негодных файлов бывает сразу много.
     */
    photoRejectedType: string
    photoRejectedSize: string
    photoRejectedName: string
    /**
     * «Поле не заполнено» С НАЗВАНИЕМ поля. `{field}` подставляется подписью.
     *
     * ⚠️ Отдельно от `required`, и не ради красоты. Голое «Tələb olunur» на
     * правке объявления в приложении означало «что-то не заполнено, догадайся
     * что»: модератор видел его на пятимесячном объявлении, у которого не было
     * поля `minGuests` — его завели позже, — и не мог сохранить НИЧЕГО, даже
     * не трогая это поле. Найдено владельцем 29.12.2026 на сборке 1.0.18.
     */
    requiredField: string
    updateFailed: string
    locationSearchError: string
    addressNotFound: string
    invalidCoords: string
    searchFailed: string
    datesRequired: string
    startBeforeEnd: string
    profileRequired: string
    extendFailed: string
    extendSuccess: string
    premiumExtended: string
    contactAfterBooking: string
  }
  offline: {
    banner: string
    toastOffline: string
    toastOfflineSub: string
    toastOnline: string
    toastOnlineSub: string
  }
}
