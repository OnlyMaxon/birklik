# Birklik.az architecture

Birklik.az is a multilingual property rental marketplace built with Next.js App Router and Firebase.

## Stack

| Layer | Technology |
|---|---|
| Web | Next.js 16, React 19, TypeScript |
| Routing and rendering | App Router, React Server Components, Server Actions |
| Validation | Zod |
| Localization | next-intl (`az`, `en`, `ru`) |
| Database and auth | Firebase Firestore and Firebase Authentication |
| Files | Firebase Storage |
| Push | Firebase Cloud Messaging over a push-only service worker (`public/sw.js`) |
| Maps | Leaflet and react-leaflet, CARTO basemap tiles |
| Functions | Firebase Cloud Functions v1, `europe-west1`, Node.js 22 |
| Payments | Azericard, RSA-SHA256 `P_SIGN` verified in a Cloud Function |
| Hosting | Cloudflare Workers via OpenNext, **Workers Paid** since 2026-09-22 |
| Package manager | pnpm workspace |
| Tests | Vitest |

There is no mobile app in this repository. The Capacitor Android wrapper was removed on
2026-09-03. The mobile client was rebuilt on Expo in a separate repository (`Birklik-mobile`)
against this same Firebase project, and has been running on real data since 2026-09-08. It is
not a passive consumer: two route handlers here exist solely to serve it — see
*Requests from the mobile app*.

## Shared domain logic: `core/`

`core/` is a **git submodule** — the repository `birklik-core`, published as `@birklik/core`.
The Expo app mounts the same submodule. Domain rules therefore exist in exactly one copy: how a
paid tier expires, what stays on display, how bookings are filtered.

```
core/src/types      listing, booking, user, notification
core/src/data       74-region directory, city aliases, filtering (with tests)
core/src/utils      premium-helper, display, images, basemap, auth-errors (all with
                    tests), validators
core/src/messages   az / en / ru translations (with a completeness test)
```

It ships as TypeScript source, so `transpilePackages: ['@birklik/core']` in `next.config.ts`
compiles it. pnpm links it through the workspace (`core` is listed in `pnpm-workspace.yaml`).

**After `git clone`, `core/` is empty** — run `git submodule update --init`, or the build fails
on an unresolved `@birklik/core`.

Changing shared logic takes three commits: one in `birklik-core`, then a submodule pointer
bump here, then the same in the mobile repo. Skip the last and the app builds against the old
version without saying so.

`core` has **no `lib: DOM`** in its tsconfig, deliberately: browser-only code will not compile
there. That is why `image-compression.ts` stayed here (canvas) and why the dead `validateFile`
was dropped rather than moved.

A shared package accumulates exports nobody imports, and **`tsc` does not report them**: a
sweep on 2026-09-10 found ten and removed them (seven notification sub-interfaces, the
`districts` list, `validateEmail`, `validatePassword`). Checking for more means grepping each
exported name across `src/`, `firebase-functions/src/` and the mobile repo, then checking
whether it is used inside its own file — a type that only feeds another export in the same
module is not dead.

`services/` has not moved. The two apps use different Firebase packages —
`firebase/firestore` against `@react-native-firebase/firestore` — so that code needs an
abstraction layer, not a copy.

Note that `pnpm test:run` also picks up the tests inside `core/`, since the submodule sits
inside this repository. That is intentional: the web suite validates the shared code too.

## Source layout

```text
core/                    # git submodule: @birklik/core, shared with the Expo app
src/
  app/
    [locale]/            # Locale-prefixed routes — see Internationalization
      (home)/            # Home page; the route group exists only for its loading.tsx
      kiraye/[city]/     # Region landing pages; layout.tsx answers 404 for unknown regions
      about/ contact/ privacy/ terms/ user-agreement/
      layout.tsx         # Mounts SiteShell with the locale from the segment
    (auth)/              # login, register
    auth/action/         # Firebase e-mail action handler
    dashboard/           # Owner cabinet; add, payment, moderator-edit, review
    property/[id]/       # Listing page: components, lib, actions, queries, validators
    api/images/[...path] # Image proxy
    api/property/        # comments, ratings — written by the mobile app over an ID token
    verify-email/
    components/          # Home-route UI only
    layout.tsx           # Document shell only: <html><body>
    site-shell.tsx       # Providers, header, footer — mounted by sections
    cookie-locale-shell.tsx  # SiteShell for non-localized routes, locale from cookie
    site-json-ld.tsx     # Organization + WebSite markup
    robots.ts sitemap.ts llms.txt/
    providers.tsx error.tsx not-found.tsx
    actions.ts queries.ts
  components/            # Shared UI and providers
  data/                  # Static domain data and filtering
  hooks/                 # Shared client hooks
  lib/
    auth/                # Session cookie, permissions, server auth actions
    firebase/            # client.ts (browser SDK), firestore-rest.ts + google-auth.ts (server)
    i18n/                # getAppTranslations
    navigation.tsx city-landing.ts locale-routes.ts property-list.ts seo.ts images.ts
  messages/              # request.ts, routing.ts — next-intl wiring only;
                         # the translations themselves live in core/
  services/              # Firebase/domain operations
  utils/                 # image-compression only — the rest moved to core/
```

Route-specific UI lives in the route's `components/` directory. Shared UI lives in `src/components`. Firebase/domain operations stay in `src/services` and do not belong in UI files.

## Two ways into Firestore

Server code cannot use `firebase-admin`: it does not run on workerd. Instead
`src/lib/firebase/firestore-rest.ts` speaks the Firestore REST API, signing a service-account
JWT with WebCrypto in `google-auth.ts`. It bypasses security rules, so it is server-only and its
key must never reach the browser.

Authenticated reads and all writes go through the browser SDK (`src/lib/firebase/client.ts`) and
are therefore governed by `firestore.rules`. Public, cacheable reads — home, region pages,
listing pages, sitemap — go through the REST client.

## Requests from the mobile app

The Expo app talks to Firestore directly with the client SDK, under `firestore.rules` — it has
no server of its own. Two operations cannot work that way, so they come here instead:

| Route | Why it is not a client write |
|---|---|
| `POST /api/property/comments` | Rules deny the client any write to `comments`: that field once allowed overwriting somebody else's reviews. The website writes it server-side under the service account. |
| `POST /api/property/ratings` | A rating recalculates `rating` and `reviews` on the listing. Rules deny the client those fields, or anyone could score a listing they never stayed at. |

Both reuse the same domain functions the website calls (`src/app/property/[id]/lib/interactions.ts`),
so there is one implementation, not two that drift.

**Authentication here is not the session cookie.** The app sends a Firebase ID token as
`Authorization: Bearer <token>`; `src/lib/auth/id-token.ts` verifies it. The two paths look
alike and are not interchangeable — a session cookie is signed with Identity Toolkit keys, an
ID token with `securetoken` keys. Swap the certificate URL and sign-in from the app stops
working entirely.

Revocation is deliberately not checked on ID tokens: they live an hour and the SDK refreshes
them. Session cookies last fourteen days, so there the revocation check is mandatory and
present.

### Digital Asset Links: `/.well-known/assetlinks.json`

A static file in `public/.well-known/`, generated by Play Console and copied verbatim. It
declares that `az.birklik.app` may handle `birklik.az` URLs and share login credentials.

Two things make the path survive deployment, and both were checked rather than assumed:

- OpenNext copies the dot-directory into `.open-next/assets` (verified in the build output).
- Wrangler's default asset ignore list is only `.assetsignore`, `_redirects` and `_headers`
  — it does not skip dotfiles, so the folder is uploaded.

`public/_headers` pins `Content-Type: application/json`. The extension would imply it anyway;
it is explicit because Google rejects the file outright on any other type.

⚠️ **Publishing this file alone changes nothing.** The Android app has no `https` intent
filter with `autoVerify` — it only handles the custom `birklik://` scheme — so no birklik.az
link opens the app yet. That half needs a new build, and the app's routes must match the
site's URLs first: expo-router resolves `/property/<id>`, but locale-prefixed paths like
`/ru/property/<id>` hit no route at all.

⚠️ The upload key (`FA:7F:0C:…`) is **not** among the three fingerprints Play Console
generated. Links verify for builds installed from Play, not for an APK signed locally.

### Apple's half: `/.well-known/apple-app-site-association`

The same idea for iOS, and the same two-halves trap: this file plus `ios.associatedDomains` in
the app. Either one missing and a birklik.az link quietly opens in the browser.

```
appIDs         BPJZ8DL23K.az.birklik.app   Team ID + bundle id
components     /property/*, /az/..., /ru/..., /en/...
webcredentials the same app — iOS password autofill, matching Android's
               delegate_permission/common.get_login_creds
```

⚠️ **The file has no extension, and must not have one** — Apple requires exactly this name. So
nothing implies its media type, and the `_headers` rule is the only source of
`application/json`. Served as `application/octet-stream` it is silently rejected: links open in
the browser and there is nowhere to look for a reason.

⚠️ The locale-prefixed paths are declared on purpose, and the app does handle them:
`+native-intent.tsx` strips `/az|ru|en` before expo-router sees the path. That hook is not
Android-specific — it runs on both platforms — so what works for the Android intent filters
works here.

⚠️ Unlike Android, there is no certificate fingerprint here, so nothing ties the declaration to
a particular build. What ties it is the Team ID: a build signed by another team will not match.

## Rendering boundaries

- Route files, layouts, metadata, cached queries, and validation are server-first.
- Firebase Authentication and the existing browser Firebase SDK require explicit client boundaries.
- `src/app/providers.tsx` owns the client provider tree.
- Protected dashboard and moderator areas use route-group layouts rather than page-level wrappers.
- `src/lib/navigation.tsx` is a temporary compatibility facade over Next navigation APIs for migrated interactive components.

### `loading.tsx` placement decides the status code

A `loading.tsx` creates a Suspense boundary, and the boundary sends headers before the page
below it has finished. Once the headers are out, `notFound()` can no longer change the status:
the visitor sees a correct "not found" page while a crawler gets a plain 200.

Two rules follow, and both are load-bearing:

- **Put a `loading.tsx` in the same segment as its page, never in a shared parent.** A root
  `src/app/loading.tsx` used to exist and silently cancelled honest status codes for every
  route underneath it. It was removed on 2026-09-22.
- **Where a route must answer 404, do the existence check in `layout.tsx`.** A layout renders
  *before* the boundary its own `loading.tsx` opens, so `notFound()` from there still sets the
  status, and the skeleton is kept. `property/[id]/layout.tsx` and
  `[locale]/kiraye/[city]/layout.tsx` both work this way. Keep those checks cheap — the first
  reads a cached query the page reuses, the second only looks up the in-memory city directory.

`generateMetadata` still needs its own `noindex` for missing records: metadata is computed in
parallel with the page and can be emitted ahead of the 404 decision.

## Caching

Public property metadata is read through the cached query in `src/app/property/[id]/queries.ts`.

- Revalidation window: five minutes.
- Global tag: `properties`.
- Per-record tag: `property:<propertyId>`.
- Mutations invalidate the narrow per-record tag through a thin server action.

Authenticated Firestore data remains client-driven and is not put in the shared Next.js data cache.

## Internationalization

All application messages live in JSON files under `src/messages/<locale>/`.

- `common.json`: truly shared words and states.
- `dashboard.json`: dashboard copy.
- `app.json`: current broad application catalog.
- Namespaces are PascalCase; nested message paths use camelCase.

The locale reaches a page in one of two ways, and which one applies depends on the route:

- **Under `[locale]`** — home, region pages and the five information pages. The locale comes from
  the URL segment: `/` is Azerbaijani, `/ru` and `/en` carry a prefix. Pass it explicitly from
  `params` into `getAppTranslations(locale)`. Do not rely on the layout: a `loading.tsx` next to a
  page creates a Suspense boundary, the page renders as a separate pass, and `setRequestLocale`
  from the layout does not reach it — which silently served Azerbaijani on `/ru/about` for months.
- **Everywhere else** — listing pages, dashboard, auth. These are not translated per URL and read
  the `NEXT_LOCALE` cookie through `cookie-locale-shell.tsx`.

Listing pages are deliberately not localized: owners enter one title, it is copied into every
language, so three URLs would be duplicate content.

There is no middleware. OpenNext supports only the edge runtime proxy, so locale prefixes are
produced by rewrites in `next.config.ts`, listed by name in `src/lib/locale-routes.ts`. **A new
page under `[locale]` must be added to that list.**

### Switching language without waiting for the server

`language` is browser state and changes on the click. `t` comes from `useMessages()`, which is
server data and only arrives with the next RSC payload. The two were therefore out of step for
one round trip, and it showed: "Home", "Add listing", "Dashboard" and the payments tab in the
moderation panel sat on the old language for a beat while their neighbours — written as
`language === 'ru' ? … : …` ternaries right in the component — changed instantly. It read as if
some labels were hard-coded.

`language-provider.tsx` closes the gap: on switch it `import()`s the target `app.json` and
serves that until `useLocale()` catches up, then drops it. The import path is relative with the
locale interpolated, exactly as in `src/messages/request.ts` — the bundler has to see the
directory to split all three locales, and it cannot do that through the package name. Each
locale lands in its own lazy chunk, so a visitor who never switches downloads none of them; the
header prefetches the other two when the dropdown opens, which makes the switch itself
instantaneous.

The upshot for new code: **take the label from `t`.** It is no longer the slower option, and a
ternary in the component is a third place for the wording to drift (the Users tab had the site
saying `İstifadəçilər` while the dictionary said `İnsanlar`).

### ⚠️ A server component is the other half of the same gap

The fix above only reaches components that read `t` on the client. A **server** component takes
the locale from the cookie and cannot know the switch happened until the next RSC payload —
so its text waits for `router.refresh()` while its client neighbours change instantly.

`property-details.tsx` was exactly that, and the listing page changed language in two visible
stages: gallery, calendar, comments and map switched at once; twenty-five labels, the city name,
the date format and the amenity names lagged a beat behind. It read, again, as if half the words
were hard-coded. Reported 2026-11-22.

It is now a client component, and the rule is: **a component whose only server-side need is
`getAppTranslations()` belongs on the client.** Converting one costs nothing in search results —
Next renders client components to HTML on the first request like any other — as long as the
data still arrives as props from a server page. Do not move queries down with it: the page stays
server-rendered and cacheable, which is where the SEO actually lives.

## Environment variables

Browser Firebase configuration uses only `NEXT_PUBLIC_*` names:

```text
NEXT_PUBLIC_FIREBASE_API_KEY
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
NEXT_PUBLIC_FIREBASE_PROJECT_ID
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
NEXT_PUBLIC_FIREBASE_APP_ID
NEXT_PUBLIC_FIREBASE_VAPID_KEY
NEXT_PUBLIC_RECAPTCHA_SITE_KEY
NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY  # optional Enterprise alternative
NEXT_PUBLIC_FIREBASE_APPCHECK_DEBUG_TOKEN  # optional, must be registered
```

Function-only credentials remain server-side and must never use the `NEXT_PUBLIC_` prefix.

⚠️ **Function credentials are Secret Manager secrets declared in code**, not `.env` files and
not `functions.config()`. `azericard.ts` shows the pattern: `.runWith({secrets: [...]})` on the
function that needs them. A deploy never wipes them — Google stores the values, the code only
names them. There is no `.env` in this project and none is wanted.

```bash
firebase functions:secrets:set APPLE_ISSUER_ID     # Users and Access → Integrations
firebase functions:secrets:set APPLE_KEY_ID        # from SubscriptionKey_<id>.p8
firebase functions:secrets:set APPLE_PRIVATE_KEY   # contents of that .p8
```

⚠️ These three belong to the nightly refund poll **only**. Without them it logs that it was
skipped and exits, and refunds rest on notifications alone. Verifying purchases needs no
configuration at all — the numeric `APPLE_APP_ID` is a constant in `app-store.ts` next to the
bundle id, because it is public (it sits in the App Store URL), never changes, and is needed for
every production purchase. Hidden in a secret it would be one forgotten setting away from
silently refusing every real receipt.

⚠️ The private key arrives with its newlines **escaped**, so the code unescapes `
` before
handing it over. Skip that and the library reports an invalid key format — never a line break,
which is what it actually is.

## Commands

```bash
pnpm install
pnpm dev
pnpm build                  # plain Next build — does NOT produce a worker
pnpm typecheck
pnpm test:run               # 102 unit tests; must pass without an emulator
                            # (45 here + 57 inside core/, which the suite picks up)
pnpm test:rules             # 90 security-rules tests against the Firestore emulator
                            # (needs JAVA_HOME)

pnpm cf:build               # OpenNext build for Workers
pnpm cf:deploy              # build and deploy the worker
pnpm functions:build
pnpm functions:deploy       # required after any change under firebase-functions/
pnpm firestore:deploy-rules
```

Three deploy targets are independent: the worker, the functions and the rules. Changing a file
under `firebase-functions/` and deploying only the worker leaves production running the old
function — that is exactly how a stale `cleanupStorage` deleted 124 live photos.

## Web push

`public/sw.js` exists for one reason: a browser will not hand out a push subscription without a
registered service worker, so `getToken` in `src/hooks/use-push-notifications.ts` needs one.
It handles `push` and `notificationclick` and nothing else.

There is no PWA. The manifest, offline caching, the `fetch` handler and the install prompt were
removed on 2026-09-03, along with the Capacitor Android wrapper — the mobile app is being rebuilt
on Expo in its own repository. The `activate` handler still deletes leftover `birklik-html-*`
caches from the old worker and can go once returning visitors have all updated.

## Listing tiers and visibility

A single helper decides whether a paid tier is in force: `src/utils/premium-helper.ts`
(`isTierActive`, `isTierExpired`, `tierRank`). It requires both a matching `listingTier` and a
future expiry date. Badges, ordering and dashboard labels all read from it — never from the
tier or the date alone.

Visibility is decided in two places on purpose:

- `isOnDisplay` in `src/lib/property-list.ts` filters lists at read time, so an expired listing
  leaves the site the moment its date passes;
- the scheduled `expirePaidTiers` function then records that in Firestore (`status: 'inactive'`,
  `expiredAt`), which is what the dashboard and the owner's renew button read.

Expired listings are never deleted. They keep their data and photos and return to the site on
renewal.

### Which upgrade a listing is offered

Decided by the tier **in force**, never by the `listingTier` field alone — an expired paid
listing keeps that field and would otherwise look VIP when it no longer is.

```
standard or expired   both steps: VIP and Premium
VIP in force          extend VIP, or move up to Premium
Premium in force      extend Premium only
```

⚠️ **Premium is never offered VIP, and that is a safety rule, not an omission.** Paying for VIP
goes through `applyPaidTier`, which clears the previous tier's expiry: the listing would become
VIP and the paid Premium days would be gone. A button that costs the buyer what they already
paid for must not exist — in its place stands a line explaining why it is missing.

Until 2026-10-10 the site did the opposite: a VIP listing was offered only Premium, and a
Premium listing got **no buttons at all**, so it could not be renewed from its own page. The
mobile app was built to the scheme above first, and the site was aligned to the app.

Photo limits and the per-tier feature lists live in `core` (`TIER_PHOTO_LIMITS`,
`photoLimitForTier`, `pricing.features` in the message catalogues). They used to be literals
inside the web editor, which is why the app promised 15 photos to everyone and silently dropped
the rest.

### Boost: lifting a listing inside its own band

A boost moves a listing to the top of **its own band** and never out of it. A boosted standard
listing outranks every other standard listing and still sits below every VIP and Premium. One
helper owns the whole rule — `core/src/utils/boost-helper.ts`:

```
isBoostActive     boostedAt within BOOST_WINDOW_MS (25 h)
compareListings   tier rank → boost → time     ← the only ordering rule on the platform
listingSortTime   boosted: moment of the boost; otherwise createdAt
```

⚠️ **The order of those three steps is a price list.** Move the boost comparison above the tier
one and a 2 ₼ boost outranks a 55 ₼ Premium. Both steps return a number, so nothing in the type
system notices. `core/src/data/filter-properties.test.ts` pins it.

The window is 25 hours, not 24, deliberately: a package is spent by a daily job, and the window
has to outlive the gap between its runs. At exactly 24 h a scheduler running five minutes late
would drop a paid listing out of the band until the next night.

Packages are 1 / 3 / 5 / 10 boosts for 2 / 5 / 8 / 15 ₼ (`BOOST_PRICES` in `core`, with the
mandatory second copy in `azericard.ts` — same reason as `TIER_PRICES`). The first boost happens
at purchase, so a single-boost package leaves **no record at all**; the rest go into
`boosts/{propertyId}` and are spent one a day by `dailyBoosts`, which deletes the record on the
last one. Buying again adds to what is left — unlike `applyPaidTier`, a boost never burns days
already paid for.

⚠️ **Boost is offered to standard listings only.** The code supports it for any band, and a race
(the listing turning VIP between the store window opening and the receipt check) applies it
harmlessly inside the paid band. But the buttons are hidden for VIP and Premium, and
`initiatePayment` refuses such a payment **before** money moves — those two already outrank every
standard listing, and selling them what they have would be dishonest.

⚠️ **The lifted listings need their own query, and without it the feature does nothing.** The
reason is pagination, not ordering: the home feed cuts pages with a cursor on `createdAt`, so an
old boosted listing sits on page three and the in-memory sort never gets the chance to lift it.
`fetchBoostedProperties` in `src/app/queries.ts` fetches them the same way, and for the same
reason, as the paid tiers — both arrive in `HomeProperties.pinned`. Region pages need no such
query: they read every listing at once, so sorting is enough.

The selector is the **presence** of `boostedAt` — the very Firestore behaviour that makes
`orderBy` silently drop documents without the field. Here it works in our favour: a listing
never boosted must not appear in that query. Never backfill `boostedAt` onto every listing "for
consistency"; the query would collect the whole collection.

`boostedAt` is server-written only and sits in the owner's forbidden-field list in
`firestore.rules`, next to `listingTier` and the expiry dates. Left open, a boost would be one
hand-edited document instead of two manats — the cheapest theft available on the platform.
`tests/rules/properties.test.ts` and `tests/rules/boosts.test.ts` hold that shut.

### The App Store till

The third till. One listing state, three tills: Azericard on the website, Google Play and the
App Store in the app. The product catalogue is **shared** — the identifiers in App Store Connect
are the same strings as in Play Console, so `verifyApplePurchase` reads the very same
`PLAY_PRODUCTS` and `BOOST_PRODUCTS` tables, and applies tiers through the same `applyPaidTier`
and `applyBoostPackage`. Only the proof of payment differs.

```
Google   client sends a purchase token, the server asks Google about it
Apple    the purchase token IS the receipt — a JWS signed by Apple, verified here
```

Verification uses Apple's own `@apple/app-store-server-library`: parsing the x5c chain, checking
it against a root, validating certificate expiry and revocation is exactly the sort of code that
fails silently and is discovered by whoever already granted themselves free Premium.

⚠️ **Apple's root certificates are embedded as base64 in `apple-roots.ts`, not shipped as files.**
`tsc` copies only what it compiles — a `.cer` next to the source never reaches `lib/`, and the
deployed function would fail reading it, in production only. The certificates were checked by
owner and fingerprint rather than by a 200 response; the commands to re-check are in the file.

⚠️ **No Apple key is needed for this.** Verifying a purchase needs only the root certificates.
The In-App Purchase `.p8` key is needed for something else entirely — polling refunds, and
answering `CONSUMPTION_REQUEST`.

⚠️ **`APPLE_APP_ID` is required for production receipts and forbidden for sandbox ones.** The
library enforces this. Until the app record exists in App Store Connect the number does not
exist, so production receipts cannot be verified at all — sandbox works fully, so development is
not blocked, but the first real purchase will fail until that variable is set.

#### Sandbox receipts are accepted on purpose

App Review buys in the **sandbox** while the app is already in the store. Refusing sandbox
receipts would therefore fail review itself: the reviewer sees "purchase doesn't work". An
ordinary user cannot produce one — it requires a Sandbox account, which only we can create, and
a build that did not come from the store. Such purchases are flagged `isTestPurchase`, exactly
as Play's licence-test purchases are, so they never count as revenue. The `Xcode` and
`LocalTesting` environments are rejected: their receipts are signed by a developer's local
certificate, which is to say by anybody.

#### Apple has no `obfuscatedProfileId`, so the binding lives in `purchaseIntents`

That Google field is what closed the "process killed after payment" hole on 2026-10-10: Google
stores the listing id inside the purchase and hands it back to the server, so an app that has
forgotten everything still gets the tier applied. Apple offers only `appAccountToken`, and it
**must be a UUID** — neither our uid nor a listing id fits in one.

So the app writes `purchaseIntents/{uuid}` — uid, listing, product — **before** opening the
payment sheet, and sends only the UUID to Apple. It comes back inside the signed receipt, and the
server reads the binding from its own database.

```
allow create   own uid, own listing (checked with a get), not blocked
allow read     nobody — the server reads it under the service account
update/delete  nobody: the intent is single-use and immutable
```

⚠️ A non-UUID in `appAccountToken` is **dropped silently** by StoreKit. The receipt would then
arrive with no binding and the hole would reopen without a single error anywhere. The UUID is
generated from `Math.random` deliberately: it is a lookup key, not a credential — guessing
someone else's buys nothing, because getting it into a receipt costs real money and the server
still compares the intent's owner with the caller.

⚠️ **`onlyIncludeActiveItemsIOS: false` is passed explicitly** when listing unfinished purchases,
and the whole interrupted-purchase protection rests on it. StoreKit counts as "active" what the
user still owns: non-consumables and live subscriptions. Tiers and boosts are **consumables** and
are not in that list. Leave the default and an interrupted purchase simply never appears —
money taken, tier not applied, no error raised.

⚠️ **Quantity is enforced in code.** On Google the "multiple copies per transaction" switch was
turned off in the console, or a buyer would pay for thirty boosts and receive ten. Apple has no
such switch, so `verifyApplePurchase` refuses any quantity other than one; the transaction stays
unfinished and Apple refunds it.

#### Refunds are pushed, not polled

A refund was never a button of ours. The customer complains to Apple, Apple refunds on its own
and merely tells us — and does so markedly more often than Google. The 2026-10-15 audit found
that a refund **took nothing back** on either till, which is invisible from outside: the buyer is
happy, the listing stays on top, the platform pays.

`appleNotifications` is an `onRequest` endpoint receiving App Store Server Notifications V2.
Its URL must be configured in App Store Connect **separately for production and for sandbox**:

```
https://europe-west1-birklik-65289.cloudfunctions.net/appleNotifications
```

⚠️ **The signature is the entire authentication.** The URL is public and holds no secret, because
Apple provides for none — exactly like the Azericard callback, where `P_SIGN` proves authenticity.
The nested `signedTransactionInfo` is verified separately: trusting its contents because the outer
envelope was signed would be a hole.

⚠️ **The response code decides whether Apple retries.** 200 means "accepted, don't repeat" and is
returned even for notification types we ignore — Apple has two dozen of them, nearly all about
subscriptions we do not sell, and refusing them would earn a day of retries. 400 means the
signature failed and a retry changes nothing. 500 means **we** broke, so please send it again:
answering 200 to our own failure loses the refund permanently.

⚠️ **Both tills now have a second line of defence, but they reach it differently.** Google is
polled nightly for `voidedpurchases`; Apple is asked for its **notification history** by
`syncAppleRefunds` (02:30 UTC, a seven-day window). Apple pushes, we also pull — because a push is
a network event, and a notification that never arrives would otherwise be a refund we never see.

⚠️ **The parsing is shared on purpose.** Both the webhook and the nightly poll hand the verified
transaction to `applyAppleRefund` in `apple-refunds.ts`. Writing it twice would guarantee that one
day a fix lands in one path and not the other, with nothing anywhere showing which path had
handled a given refund. That already happened once with comments, until they were unified in
`interactions.ts`.

⚠️ `CONSUMPTION_REQUEST` is still **not** answered, even though the key now exists. Apple asks
whether the item was consumed in order to decide the refund, and the answer travels through the
App Store Server API. It is logged loudly so the silence is visible rather than assumed.

#### Verifying the URL: there is no button

⚠️ **App Store Connect offers no "send test notification" control** — checked by eye on
2026-10-25. The `App Information` page shows the two URL fields and `Edit`, nothing more. Nor does
it offer a version choice any longer: Apple retired V1, so a new configuration is V2 by
construction.

The only way to request one is the App Store Server API, signed with the In-App Purchase key:

```
pnpm apple:test-notify -- --key <path to AuthKey_XXXX.p8> --issuer <uuid>
pnpm apple:test-notify -- --key ... --issuer ... --sandbox
```

`apple-admin.ts` takes a **path** to the key, never its contents: the keys live in
`D:\VS\Birklik-mobile\Keys`, a folder excluded from git in its entirety. The script asks Apple to
send a `TEST` notification, then polls `getTestNotificationStatus` and prints what Apple saw from
its own side — including the HTTP code we answered — and finally re-verifies the returned payload
with **our** verifier.

⚠️ That last step is the point. Reaching the endpoint only proves the network works; re-verifying
proves our signature check agrees with Apple, which is the part refunds actually depend on. The
run also settles something nothing else can: whether the stored `.p8` is really the In-App
Purchase key rather than one of the three other Apple keys of ours, which are indistinguishable
from the outside.

⚠️ **The In-App Purchase key is named `SubscriptionKey_<KEYID>.p8`, not `AuthKey_…`.** APNs and
DeviceCheck keys arrive as `AuthKey_…`; inside, all of them are ordinary ECDSA keys. The filename
is the only external way to tell them apart, and picking the wrong one earns a permissions error
whose cause is unguessable.

⚠️ **A 401 against production is normal until the app has shipped.** The production host of the
App Store Server API answers 401 to *every* call while the app has no released version; access
opens with the first release. Measured on 2026-10-25: the same key, the same issuer, the same
bundle id — production 401, sandbox `SUCCESS`. Read as "the key is wrong", this sends you
rummaging through four interchangeable-looking `.p8` files. `apple-admin.ts` says so explicitly on
a 401, because nothing else will.

The first end-to-end run, 2026-10-25 in sandbox, proved four things at once:

```
Apple's own view     SUCCESS
our log              [AppleNotify] Проверочное уведомление дошло…  → 200
our verifier         signature accepted, notificationType TEST
version              2.0  ← App Store Connect no longer offers a choice, and
                           this is the measurement rather than the assumption
```

Until that run, not one line of the Apple code had ever executed.

⚠️ `REFUND_REVERSED` is **not** acted on automatically. Re-applying would count the tier from
today, granting more than was bought. The claim is flagged `needsManualRestore` and logged as an
error.

### The store page is also an API, and it is a different one

⚠️ **Two Apple APIs are in play and they are easy to confuse.** The *App Store Server* API
(above) answers questions about purchases and is signed with `SubscriptionKey_…`. The *App Store
Connect* API drives everything the console shows — description, screenshots, products, pricing —
and is signed with the `AuthKey_…` created for `eas submit`. Same JWT shape (ES256, `kid`, issuer,
`aud: appstoreconnect-v1`), different host, different key, different permissions.

The whole 1.0.15 store page was filled through it on 2026-10-29. The mapping is mechanical:

```
description, keywords, URLs   appStoreVersionLocalizations
subtitle, privacy policy      appInfoLocalizations
categories, age rating        appInfos / ageRatingDeclarations
screenshots                   appScreenshotSets -> appScreenshots
products                      inAppPurchasesV2 + localizations, screenshot, availability
price and territories         appPriceSchedules / appAvailabilities
reviewer login and notes      appStoreReviewDetails
```

⚠️ **`MISSING_METADATA` on a product does not mean metadata.** All eight products stayed in that
state with names, descriptions, prices and review screenshots all present. The real cause was a
missing `inAppPurchaseAvailability` — the territory list — on four of them. The console says the
same sentence either way, so the only way to find it was to diff a ready product against a stuck
one, relationship by relationship.

⚠️ **Pricing and Availability for the *app* was empty, and nothing said so.** No price schedule,
no `appAvailabilityV2`; both answer 404 when unset, which reads identically to "this endpoint does
not exist". An app that is for sale nowhere cannot be submitted, so this silently blocked the
whole release while every other section looked finished.

⚠️ **The version string must equal the build's marketing version.** The record said `1.0`, the
builds carried `1.0.15`, and a build whose version does not match simply never appears in the
picker. It looks exactly like a build that failed to upload.

Three shapes that cost time and are impossible to guess:

- **Versions are mixed on purpose.** Products are read under `/v2/inAppPurchases/…`, but their
  localizations are *created* in the `/v1/inAppPurchaseLocalizations` collection with the
  relationship named `inAppPurchaseV2`. Posting to `/v2/` demands a `version` relationship that an
  unsubmitted product does not have yet.
- **Uploads take three calls**: reserve (`POST`, returns upload operations), `PUT` each operation,
  then `PATCH uploaded: true` with the md5 of the whole source file. Skip the third and the file
  exists but is invisible.
- **Inline creation needs literal `${local-id}` ids**, dollar sign and braces included, both in
  `included` and in the relationship that points at it.

⚠️ **Products are not swept into a review submission by themselves.** The 1.0.15 version went
to review carrying exactly one item — itself — while all eight purchases stayed
`READY_TO_SUBMIT`. Submitting them on their own is refused:
`STATE_ERROR.FIRST_CONSUMABLE_MUST_BE_SUBMITTED_ON_VERSION`. The first consumable has to travel
with a version, and `reviewSubmissionItems` has no relationship to a purchase at all — only
`appStoreVersion`, `appEvent`, custom product pages and experiments. So this one step cannot be
automated: the products are attached to the version in the console before submitting.

The cost of missing it is invisible and large: the app is approved, ships, and has no purchases.
`loadPlans` returns nothing and the tier and boost screens say the store is unavailable.

Withdrawing is `PATCH /v1/reviewSubmissions/{id} {canceled: true}` — aimed at the one in
`WAITING_FOR_REVIEW`, since an empty `READY_FOR_REVIEW` draft sits beside it and answers "not in
cancellable state". The version then reads `DEVELOPER_REJECTED`, which is *we* pulled it back
rather than Apple refusing it; everything already filled in survives.

⚠️ **Game Center can be on without anyone turning it on.** Submission demanded the
`com.apple.developer.game-center` entitlement "be added in Xcode" for an app that has no games.
The cause was `gameCenterAppVersions.enabled: true` on the version, and the fix is a `PATCH` to
`false` — not a new build carrying a capability the app has no business holding.

⚠️ **App Privacy is not in the API at all.** Five plausible routes, five 404s. The questionnaire
is the one part of a submission that must be clicked by a human, so any automation here stops
short of the finish line by construction.

### Finishing a payment when the connection dies

Two tills, one effect — and they recover from an interruption in completely different ways.
This section exists because the difference is the whole risk picture.

```
Google Play   the app itself returns to an unfinished purchase on every payment screen, and
              Google refunds an unacknowledged purchase after three days by itself
Azericard     a payment leaves `awaiting_payment` ONLY through the bank's callback. No
              callback, no reconciliation — nobody finds out
```

**The Play side is now closed.** `verifyPlayPurchase` claims the receipt token with a
`create` on `playPurchases/{purchaseToken}` before applying anything, and until 2026-10-14 it
answered *any* already-claimed token with success. That was a silent money hole: if the function
died between claiming the token and `applyPaidTier`, the app's retry got "already applied" and
then **consumed the product** — and consuming is the acknowledgement that stops Google from
refunding. Charged, nothing granted, no refund, nothing in the log.

The claim now carries `applied: false` and only gets `applied: true` once the tier or the boost
is in place. A claimed-but-unapplied token is **finished off** instead of being reported as
done. Recognising old claims written before the flag works off the trace of the work itself —
`expiryDate` for a tier, `boostedAt` for a boost. Applying twice at worst grants an extra day or
an extra boost; not applying takes the buyer's money, so the error is deliberately biased
towards the buyer. The payments-log entry is written once per receipt: on the recovery path the
log is checked by `purchaseToken` first, or one purchase would count as revenue twice.

The Azericard side has no reconciliation, and that gap cannot be closed from inside this
codebase: `azericardCallback` is reached through the buyer's browser, `expireStalePayments` flips
an unanswered payment to `expired` after 24 h, and no status request (Azericard `TRTYPE=90`) is
implemented, so nothing ever asks the bank what happened to an order. Closing it properly means
a reconciliation job against the bank.

**Measured 2026-10-15, and the result matters more than the theory.** The whole ledger was read
and every suspicious payment traced to its listing and its payer:

```
51 payments total — 41 by card, 10 from the app (8 of them licence-test purchases)
card:  6 completed · 14 failed · 21 expired · 2 awaiting at the time of reading
```

Fourteen `failed` records are the important ones: the bank's callback **does** reach us, on
declines as well as approvals — 20 of 41 attempts got an answer. And of the 21 `expired`, every
single one was accounted for: 16 fall in dense June clusters from the launch weeks (six
identical Premium attempts inside one hour on 7 June), 19 have listings long since deleted as
abandoned drafts, one was a deliberate test by the owner on 10 October, and one more resolved
itself four minutes later — the buyer retried and that second payment is `completed`. The owner
checked the single remaining case with the buyer directly: **no money had been charged.**

So `expired` means "the person reached the bank page and did not finish", not "we lost an
answer". The theoretical gap stands; there is no evidence it has ever cost anyone money.

`pnpm payments:stuck` in `firebase-functions` is the tool for the next time. It changes nothing,
and it reports the **trace of the work** rather than the live tier — an expiry date ever written
and matching "payment date + duration". Asking `isTierActive` was the first version of that
check and it was useless: a 14-day VIP bought in August is expired by September anyway, so
"no tier" said nothing. ⚠️ And a tier in the database is **not** proof of payment either —
moderators set `listingTier` and the expiry dates by hand from their editor, and nothing records
which author wrote them. Only the bank's cabinet knows about money.

### A refund has to take back what it paid for

Found and closed 2026-10-15, and it had been open since the first paid listing. The whole audit
was hunting "paid and got nothing"; this is the mirror image — **got the money back and kept the
service** — and it is invisible from the outside, because the buyer is happy and files no
complaint.

```
card    the TRTYPE=22 branch marked the payment `reversed` and never touched the listing
Play    refunds were not visible at all: no Pub/Sub notifications, no voidedpurchases poll
```

The card half had even been written down before: when `performReversal` was deleted on
2026-08-09 the note said "a successful reversal did not downgrade the listing — it let you take
the money back and keep premium". The function went; the hole stayed and merely became
unreachable from outside.

Both halves now go through two revoke functions, next to the apply ones and for the same reason
— one effect, two tills:

```
revokePaidTier       listingTier → standard, isFeatured → false, both expiry fields DELETED
revokeBoostPackage   boostedAt DELETED, boosts/{id} removed, remaining boosts forfeited
syncPlayRefunds      daily 02:00 UTC — asks Google for voided purchases, revokes, marks the claim
```

⚠️ The expiry fields and `boostedAt` are **deleted, not blanked**. An empty string is still a
present field, and both the pinned-band query and the boosted query select on *presence* — a
blanked `boostedAt` would keep a refunded listing in the homepage's pinned band with no boost
behind it.

⚠️ `type=1` is mandatory on `voidedpurchases.list`. The default returns **subscriptions only**,
and every product here is one-time — without it the list would always come back empty and the
hole would look closed.

⚠️ The poll looks a week back on a daily schedule. Repeats are harmless (the claim carries a
`voided` flag) but a missed run is not: Google keeps voided purchases for about thirty days and
what is missed cannot be recovered.

⚠️ A refund issued from the **bank's own cabinet** probably never reaches `azericardCallback` at
all — the callback hangs off our `BACKREF`. So the card half is not self-sufficient: a manual
refund needs a manual downgrade. `pnpm payments:stuck` lists reversals and flags the ones whose
revoke was never recorded.

The same audit closed two smaller things in the callback. The amount in the callback is now
compared to the amount we computed when the payment was created: the bank's signature covers
`AMOUNT`, so it cannot be forged, but a signature only proves "the bank signed this", not "the
bank charged what we asked".

⚠️ **The comparison refuses an underpayment only, and that asymmetry is deliberate.** The first
version of this check refused *any* mismatch — and that was dangerous in exactly the way the
rest of this section is about. The bank's `AMOUNT` format has never been verified against a live
callback here: if it ever arrives in minor units (`5500` for 55 ₼) or with another decimal
separator, a strict check would start rejecting **every correct payment** — money charged, tier
withheld, across the board. So: paid less → refuse and flag `needsRefund`; paid more → apply and
log loudly, because a changed format must never cost the buyer their purchase; unparseable →
skip the check entirely. And `applyPaidTier` now **survives a listing that was deleted between payment and
callback**: `update` on a missing document throws, the throw would 500 the bank's callback, and
the payment would stay in `awaiting_payment` for ever — money taken, ledger reading "awaiting".
That guard already existed in `applyBoostPackage`; it did not here. Such a payment is marked
`needsRefund` and shows up first in `pnpm payments:stuck`.

### Who changed this listing's tier

`listingTier` and the expiry dates have **two** possible authors: a confirmed payment and a
moderator's hand. The document keeps only the result, so until 2026-10-15 "who gave this listing
Premium" had no answer at all. The payment audit of that day ran straight into it: one listing
had its tier fields removed outright and nothing could say whether that was a refund, a job, or
an edit.

`auditTierChanges` — a Firestore `onUpdate` trigger on `properties/{id}` — now records every
change to `listingTier`, `premiumExpiresAt`, `vipExpiresAt`, `isFeatured` and `boostedAt` into
`tierAudit`, with before/after values and a classification:

```
оплата                  a payments record for this listing completed within 3 minutes
возврат денег           … or reversed within 3 minutes
ночная задача подъёма   only boostedAt moved, and boosts/{id}.lastBumpAt is fresh
РУКАМИ                  nothing explains it — logged as a warning as well
```

⚠️ **A trigger, not a write from the browser, and that is the whole point.** An edit made in the
Firebase console would never reach a client-side log — and that is exactly the kind of edit that
happened on 2026-08-31. The trigger sees every write to the document regardless of its author.

⚠️ The cost is one function invocation per listing update. `auditTierChange` therefore starts by
diffing those five fields and returns on an ordinary text or photo edit before issuing a single
database read.

⚠️ A trigger has no signed-in user, so the author comes from `updatedBy`, written by the
moderator editor — and it is trusted **only when `updatedAt` changed in the same write**.
Otherwise it is the author of the *previous* edit, and attributing a console edit to them is
worse than admitting the author is unknown.

Writes to `tierAudit` are denied to everyone in `firestore.rules`, moderators included — a log
that can be edited is not a log. Moderators may read it. `pnpm tier:audit` and `pnpm tier:hand`
in `firebase-functions` print it, the second filtering to changes no payment explains.

⚠️ The log starts at deployment. Nothing before it can be reconstructed.

## Revenue: counted from the payment log, not from the tills

`revenue/{YYYY-MM}` holds one document per month — what the platform earned, split by till and
by product. Built on 2026-11-12 so the owner can see a month without opening three consoles.

⚠️ **A trigger on `payments`, not an addition from each till.** There are three tills and a
fourth will appear one day; a till that forgets the counter forgets it *silently* — revenue
just comes out lower than it was, and the only way to notice is a reconciliation against the
bank. The payment log is already shared by every till, so anything that reaches it reaches the
counter. Same reasoning as `auditTierChanges`.

⚠️ `onWrite`, not `onCreate`. Apple and Google write a payment already `completed`; the bank
writes `awaiting_payment` first and only flips it in the callback. An `onCreate` would have
missed **all** of the bank's revenue — the manat revenue, the one that gets reconciled.

⚠️ Cloud Functions triggers are at-least-once: the same event can arrive twice, and a 55-manat
payment would be counted twice with no way to explain the gap. The guard is `revenueCountedAt`
on the payment itself, written in the **same transaction** as the increment. That write fires
the trigger once more; the second pass sees the mark and stops on the first condition.

What a month document holds, all fields optional because it is assembled by `FieldValue.increment`
— a month with no boosts has no `byKindAzn.boost` field at all, not a zero:

```
grossAzn            total in manat (gross)
gross               per currency, as charged: {AZN: 75, USD: 10}
byProviderAzn       azericard | app_store | google_play
byKindAzn           tier | boost
count, countByProvider
estimatedCount      counted from our price list, not from a receipt
unconvertedCount    currency with no rate — not in grossAzn
missingAmountCount  no amount anywhere — counted in `count` only
refundedAzn, refundCount
usdRate             the rate this month was counted at
```

⚠️ **The figures are gross.** Apple and Google keep their share, so the total will not match what
lands in the bank. The moderation tab says so under the total — without that line the owner
reconciles, finds a gap, and concludes the counter lies.

⚠️ Sandbox purchases are excluded (`isTestPurchase`), or an App Store reviewer would run up the
month. `amount_mismatch` is excluded too: money was taken but it is an underpayment waiting for
a human decision, and until that decision there is no revenue.

⚠️ **The month is Baku's** (UTC+4, no DST since 2016). A payment at 02:00 on 1 December in Baku
is 30 November in UTC; counted by UTC it would land in November while the owner's statement puts
it in December.

⚠️ Google's receipt response carries **no price at all** — a property of the Play Developer API,
not a gap of ours. Until 2026-11-12 Play payments had no amount in the log and no count could
include them. They now carry our own price-list figure, tagged `amountSource: 'pricelist'` so
"from the price list" is never passed off as "from the receipt". That price list lives in
`firebase-functions/src/payment/prices.ts` — one copy inside the functions package, a second in
`core/src/data/pricing.ts` for the site and the app. **Changing a price means editing both.**

A refund lands in the month the purchase was *earned*, not the month of the refund — otherwise
the earlier month stays permanently overstated. It is kept as `refundedAzn` rather than
subtracted from `grossAzn`: "earned 300, refunded 55" is a different conversation than
"earned 245". ⚠️ Only store refunds arrive here; a refund made from the bank's cabinet never
reaches us at all.

Writes are denied to everyone in `firestore.rules`, moderators included — a monthly total that
can be typed in from a browser reconciles with nothing. Moderators only read it.

⚠️ **The two surfaces show it in different places, deliberately.** The app still has its own
Revenue tab (`src/app/moderation/revenue-view.tsx`). On the site the standalone tab is gone: on
2026-11-17 the owner asked for one monthly report instead of four scattered numbers, so payments
became a section inside **Reports** (below). Labels stay in the shared dictionary under
`moderation.revenue*`, so the wording cannot drift between the two.

⚠️ The counter starts at deployment. Earlier payments are not backfilled — the owner's call on
2026-11-12.

## Reports: one month, four sections, no new queries

`src/app/dashboard/review/components/reports-tab.tsx` — the site moderation panel's **Reports**
tab. One selected month at a time: who signed up, who booked, which listings appeared and on
which plan, and what was paid. Added 2026-11-17.

⚠️ **It reads nothing of its own.** The moderation page already loads every user, booking,
listing and revenue month in one `Promise.all` for the tabs next to it; Reports is a second view
of the same arrays, passed in as props. That is why the feature needed no new security rules and
no new index — and why adding a *query* here later would be the wrong instinct.

⚠️ **Months are Baku months**, via `bakuMonth` in `core/src/utils/months.ts`. The server's
revenue counter divides months the same way. Take the month from `toISOString()` instead and a
payment made at 02:00 on the 1st in Baku lands in the previous month in the report while the
counter has it in the next one — the two then disagree by a day with nothing on screen to
explain it.

⚠️ **Records with no `createdAt` belong to no month, and the tab says so out loud.** Such
documents exist in production (one profile in 134). Silently dropping them would make the months
fail to add up to the totals on the neighbouring tabs, which is exactly the trap
`orderBy('createdAt')` already set once on the Users tab.

⚠️ **The plan shown is `listingTier` — the plan chosen at posting, not the one in force now.**
For a report about last month that is the only honest answer: a Premium period may have expired
since, and "currently in force" would show a plain listing where Premium was paid for.

⚠️ `reports` as a tab id was already taken — it means *complaints about comments* and has since
the beginning. The monthly report is `monthlyReports`, so `?tab=reports` keeps leading where it
always did.

**The summary tiles are the section filter.** Clicking a tile leaves only that section below;
clicking it again, or the "show all" button, clears the choice. The tiles are `button`s with
`aria-pressed`, not `div`s with an `onClick`: a screen reader has no other way to tell a pressed
tile from an ordinary one. The choice deliberately survives a change of month — having picked
Bookings, the owner pages through months *by bookings*, and resetting each time would undo what
they just pressed.

⚠️ **The filter never reaches the export.** Print follows the screen because the filtered
sections are simply not in the DOM, but the Excel button always writes the whole month. That is
the owner's decision of 2026-11-19, and it is not an oversight to "fix": a file holding half a
report carries the same name as a full one, and the two cannot be told apart afterwards.

**Print and Excel.** Print is `window.print()` and a `@media print` block in
`moderation-queue.css`; "save as PDF" is the browser's own dialog. Excel gets a **real `.xlsx`**,
built by `xlsx.ts` with no library at all: the package is a zip of a handful of XML parts, and a
zip whose entries are *stored* rather than deflated needs nothing but a CRC32 — about sixty
lines, against the 400 KB of SheetJS or ExcelJS. The price is size (a month lands near a hundred
kilobytes instead of ten), which costs nothing for a file that goes straight to disk.

⚠️ **This replaced a CSV in November 2026, and the reason was not taste.** Names arrived as
mush — `XÉ™yal` for `Xəyal`, `â€"` for a dash — and the BOM was never the culprit: it was there
all along. The leading `sep=;` line was. **Seeing it, Excel takes an older parsing path and stops
honouring the BOM**, reading UTF-8 as a single-byte code page. A CSV cannot have both a
dependable separator and dependable letters: drop `sep=;` and the letters come back, but on a
machine whose list separator is a comma the whole report lands in one column. `.xlsx` has no such
fork — the XML declares its encoding.

Four things follow that CSV could not express at all, and all four were complaints: column
widths (no more `########` where a date should be), real dates and real numbers (the money column
adds up, the date column sorts), **one sheet per section** instead of one sheet where column `C`
meant five different things, and a frozen header row with an autofilter.

⚠️ **Dates are written as Excel serials shifted by the Baku offset**, the same one `bakuMonth`
uses — `BAKU_OFFSET_MS` is exported from `core/src/utils/months.ts` for exactly this. Use UTC and
a record made at 02:00 on the 1st lands on the right sheet under the previous day's date.

⚠️ **The style indices in `xlsx.ts` are positional.** `STYLE_DATE = 2` means the third `xf` in
`styles.xml`. Insert one in the middle and every format shifts at once, with no error anywhere —
dates simply become five-digit numbers. The same goes for the zeroth font, fill and border, and
for fill number one having to be `gray125`: Excel treats the first two fills as reserved and
calls the workbook corrupt without them.

⚠️ **There are always five sheets, even when a section is empty** — an empty sheet carrying "no
records this month" answers the question that a missing sheet makes you hunt for.

## A new booking notifies the owner and every moderator

`onBookingCreated` — a Firestore `onCreate` trigger on `bookings/{id}` — writes a notification
into the owner's `users/{uid}/notifications` and into every moderator's. `onNotificationCreated`
then delivers the push, as it does for every other kind.

⚠️ **It has to be server-side.** Moderators are found by `users.isModerator`, and the rules let
only a moderator read someone else's profile. A guest making a booking cannot obtain that list —
by design, not by oversight.

⚠️ **It also closed a hole.** Until 2026-11-12 the owner's notification was sent by the *site*,
from `createBookingAction`. The app's `createBooking` merely wrote the document, so a booking
made from a phone never reached the owner at all — invisible from outside, because the owner
sees the request whenever they next open their account. The client-side send has been removed:
keeping both would give the owner two notifications per booking made on the site.

A moderator's copy carries `forModerator: true` and leads to the moderation panel, not to "My
bookings" — the moderator has no such booking of their own and would land on an empty screen.
The app's moderation screen therefore accepts `?tab=` to open a section directly.

## A new registration notifies every moderator

`onUserCreated` — a Firestore `onCreate` trigger on `users/{userId}` — writes a `newUser`
notification into every moderator's `users/{uid}/notifications`. `onNotificationCreated` then
delivers the push, as it does for every other kind, so this needed no new build of the app.

⚠️ **The trigger watches the profile document, not the account.** Firebase offers
`functions.auth.user().onCreate`, and it is the wrong tool here: registration happens in two
steps. The account is created first, and only then is the profile written with the name, email
and phone — on the site by the `completeRegistrationAction` server action, in the app by the
client right after `createUserWithEmailAndPassword`. An account trigger would outrun the second
half, and moderators would be told "somebody registered" with no name. The profile document, by
contrast, is born filled in, and both platforms write it the same way — one dispatch covers the
site and the app, exactly as with `onBookingCreated`.

⚠️ The flip side: a registration that breaks between creating the account and writing the
profile produces no notification. That is not a loss — no such record appears in the People
section either, so there is nothing to tell a moderator about.

Sound is the system default: no channel was ever chosen for this kind, and dropping it into
"Rezervasiyalar" would lie to the person in their phone settings. For scale: two moderators,
46 registrations in the last thirty days.

## A push token belongs to the phone, not to the person

`claimPushToken` — an `onWrite` trigger on `users/{userId}` — strips a freshly written FCM token
from every other account that still holds it. Last login on a device wins, which is the only
correct rule: "this phone is mine" means exactly that somebody signed into it most recently.

The app removes its own token on sign-out (`removePushToken`), but that only runs on a deliberate
sign-out through the button. After a reinstall, a data wipe or an expired session the token stays
on the old account forever; the next person signs in, `arrayUnion` adds the same token to them,
and the phone is now registered to two people at once.

⚠️ **This had already happened at scale.** On 2026-12-19 the database held 4 such tokens across 11
records, the worst being **one phone registered to six accounts** — `apple.review@birklik.az`, the
owner's moderator account and two duplicate pairs of real users. It caused no missing pushes; it
caused the opposite, other people's notifications landing on one screen. The existing records were
cleared in one pass by removing each shared token from *all* holders: nothing in the array says who
the rightful owner is — there is no timestamp and no device marker — and the device re-registers on
its own, because `registerPushToken` runs on every app launch.

⚠️ **It cannot be fixed in the app.** The rules forbid writing to someone else's profile, rightly
so; only the server can strip a stranger's token. That is also why the fix needed no new build of
the app — a functions deploy was enough.

⚠️ **No loop.** The cleanup only *removes* tokens, and on such a write the function computes an
empty "added" list and stops before touching Firestore. It is called on every write to
`users/{id}` — a renamed profile, a tier change, a block — and that cost is deliberate: with no
added token it returns on its first line.

## Scheduled functions

All in `europe-west1`, defined in `firebase-functions/src/index.ts`. They are deployed
separately from the worker — `pnpm functions:deploy`. A fix that only sits in the repository
is not in production; a stale deployment of `cleanupStorage` once deleted 124 live photos for
that reason (see `AUDIT.md`).

| Function | Schedule | What it does |
|---|---|---|
| `cleanupDrafts` | every 2 hours | Expires stale payments, then removes abandoned drafts. Skips a draft while its payment is still `awaiting_payment`. |
| `expirePaidTiers` | daily 03:00 UTC | Marks listings whose paid tier ran out as `inactive` and records `expiredAt`. Deletes nothing. |
| `dailyBoosts` | daily 01:00 UTC | Spends one boost per listing from `boosts/`, deletes the record on the last one. 01:00 UTC is 05:00 in Baku — the lift has to land before people start browsing. Skips **without spending** when the last boost is under 20 h old (scheduler retries and manual runs must not burn paid days) or when the listing is off display (a paid day on a hidden listing is a day nobody sees). Removes records whose listing is gone, and abandoned ones after 90 days. |
| `syncPlayRefunds` | daily 02:00 UTC | Asks Google for voided purchases (refunds, chargebacks) and takes the paid tier or boost back. Looks a week back so a missed run is caught up; repeats are safe through the `voided` flag on the claim. 02:00 UTC sits between `dailyBoosts` and `expirePaidTiers`, so refunds are settled before expiry dates are counted. |
| `cleanupStaleRequests` | Sundays 05:00 UTC | Removes cancellation requests whose booking no longer exists. |
| `cleanupStorage` | Sundays 04:00 UTC | Removes unreferenced images, `temp/` files and old avatars. Aborts if orphan candidates exceed 5% of the bucket — that shape of result means a URL format stopped being recognised, not that users deleted a hundred photos. |

Deletion of expired listings is deliberately not implemented: an expired listing keeps its
data and photos indefinitely and only leaves the site.

## Geography

Two controlled axes plus one legacy label:

| Field | Role |
|---|---|
| `city` | Region, from the 74-entry directory. Drives region landing pages, the city filter, breadcrumbs and the sitemap. |
| `locationTags` | Places inside a region: villages from `cityDistricts`, Baku districts and metro stations from `cityLocationOptions`. Selected in `CityLocationPicker`; the search filter uses these. |
| `district` | A display label only — a copy of `locationTags[0]`, typed as a plain string. Kept for older records; render it through `districtLabel`. |

`cityDistricts` currently covers 15 of the 74 regions.

### Place names are matched by fold, not by a synonym list

An Azerbaijani place has several legitimate spellings — `Qəbələ`, `Gabala`, `Gebele`, `Габала`
— and users type whichever one they know. `core/src/data/place-match.ts` folds a spelling to a
single comparable form: Azerbaijani letters, Cyrillic transliteration, English digraphs
(`sh`/`ch`/`kh`) and the `q`↔`g`, `x`↔`h` alternations.

The fold is applied to **both** sides of every comparison — to the query and to each of the
four spellings a city carries in the directory. That is what makes it work: any spelling
already in `cities` matches by construction, and the fold only adds deviations on top. The
alias table in `city-aliases.ts` is left for cases where the *names* differ rather than the
spelling (`Bakı`/`Baku`, `Gəncə`/`Ganja`); it is no longer the mechanism.

A typo is forgiven in exactly one place — the suggestion list, where the user sees what was
offered and picks. It is **not** forgiven in `filterProperties` or before geocoding, where only
the result is visible and there is nothing to check it against.

⚠️ `String.prototype.normalize` is deliberately not used: `core/` is shared with the React
Native app, and normalization in Hermes depends on the Intl build. Every substitution is an
explicit table.

⚠️ `resolveCityQuery` must run before any Nominatim call. Measured 2026-09-25: `Gebele` returns
`Qədim Qəbələ, 8 Noyabr prospekti, Xətai rayonu` — a street in **Baku**, not the city Qəbələ.
The response is successful and plausible, so nothing catches it; the listing silently got a pin
in the wrong region. The website already did this; the app did not.

The directory itself is guarded by a collision test in `place-match.test.ts` — no spelling of
one city may match another. It found three wrong Russian names on its first run (`Hacıqabul`
and `Xaçmaz` both carried `Хачмас`).

## Known technical debt

- A blocked person's paid days keep burning. Blocking pulls their listings off the storefront
  but `premiumExpiresAt` and `vipExpiresAt` still expire on schedule, so a long block eats days
  the person paid for. Freezing the dates would be fairer but gives them a second meaning, which
  every query reading them would have to learn. Left as a decision for the platform owner; see
  "Blocking a person".

- The dashboard screen remains large and should be split into smaller route-local components.
- Most authenticated reads still use the browser Firebase SDK; moving them server-side requires a Firebase session-cookie layer.
- Booking conflicts are checked when a booking is created, approved and edited, but Firestore
  does not lock date ranges, so two simultaneous requests can still both be accepted. Bookings
  carry no payment, so the owner resolves this by hand; a slot-document design was considered
  and judged disproportionate.
- `cityDistricts` has no entries for most regions, so the second location level is unavailable
  outside the 15 listed there.
- The mobile app creates a booking without a transaction: a client transaction cannot run a
  query inside itself, so it checks availability and then writes. The website does this inside
  a server action. Two requests in the same second are both accepted; the owner confirms
  bookings by hand, so this is tolerated rather than fixed. Move it into a Cloud Function if
  bookings ever start arriving.
- No reconciliation with Azericard. If the bank ever approves a payment whose callback does not
  reach us, the money is charged and the tier is not set, and nothing detects it. Measured on
  2026-10-15: no case of this has been found in the whole ledger, and the callback demonstrably
  arrives on both approvals and declines — so this is a latent gap, not an active leak.
  Implementing the bank's status request (`TRTYPE=90`) on a schedule is the real fix; `pnpm
  payments:stuck` is the manual stand-in. See "Finishing a payment when the connection dies".
- Refunds issued from the Azericard cabinet are not detected. `azericardCallback` only hears
  about a reversal that comes through our `BACKREF`; a refund made by hand in the bank's own
  interface never reaches us, so the downgrade has to be done by hand too. The Play half is
  automatic (`syncPlayRefunds`). See "A refund has to take back what it paid for".
- Play revenue is counted from our own price list, not from the receipt. The Play Developer
  API does not report the price of a one-time purchase at all, so `verifyPlayPurchase` writes
  the price-list figure and tags it `amountSource: 'pricelist'`. Exact for the Azerbaijani
  storefront, an estimate for any other; the moderation tab says how many purchases in the
  month were counted this way. The real fix is asking Play for the regional catalogue price.
  See "Revenue: counted from the payment log".

- `bakuMonth` exists in two copies: `core/src/utils/months.ts` for the site and a private one
  in `firebase-functions/src/revenue/record-revenue.ts` for the server. The functions package
  has its own `package.json` with no `@birklik/core` in it, and the deployment would not carry
  the workspace package along, so sharing the one definition means first making functions depend
  on core. Until then: change the offset in one and you must change it in the other, or the
  report and the counter start cutting months in different places. See "Reports".

- Tier changes made before 2026-10-15 cannot be attributed. `auditTierChanges` logs every change
  from its deployment onwards, but the history before it is gone — including the listing whose
  tier fields were removed outright on 2026-08-31. See "Who changed this listing's tier".
- Test coverage is pure logic only — no component or end-to-end tests. What is covered: tier
  logic, display rules, filtering, place-name folding, image URL handling, basemap URLs,
  auth-error and translation completeness, file validation, publication logic, the Firestore
  REST client, and the security rules. What is not: any rendered screen, the payment callback,
  and the scheduled functions.
- The search bar's dropdowns are positioned from JavaScript because they render in a portal at
  `<body>`; `.hero` has `overflow: hidden` and would clip anything hanging below the cover
  image. See `src/app/components/field-popover.tsx` — an earlier attempt set
  `overflow: visible` on the card, which is the wrong level and had no effect.

## Security rules

`pnpm test:rules` runs 163 tests against the Firestore emulator: it starts the emulator, runs
`vitest` with `vitest.rules.config.ts`, then shuts it down. Tests live in `tests/rules/` and are
excluded from the default suite, because `pnpm test:run` must pass without an emulator.

The emulator project is `demo-birklik-rules`. The `demo-` prefix is what guarantees the SDK
cannot reach the real Firebase even if environment variables say otherwise.

It needs a JDK — set `JAVA_HOME` to `/c/Program Files/Java/jdk-26.0.2.1` on the dev machine. A
bare `java -version` still reports 1.8 there because an Oracle shim comes first on PATH.

Two habits these tests exist to enforce:

- **`request.resource.data` on an update is the whole document after the write**, not the changed
  fields. Guarding with `keys().hasAny([...])` therefore also matches fields nobody touched. Use
  `diff(resource.data).affectedKeys()` on updates, plain `keys()` only on creates.
- **Writing a field its existing value does not make it an affected key.** A rule that forbids
  changing `status` will still allow a write that sets `status` to what it already was.
- **A token claim the test context does not set is absent, not false**, and the helpers must
  imitate a real token. `authenticatedContext(uid)` with no claims builds a token carrying no
  `email_verified` at all; when the rules started requiring it on 2026-12-22, five existing
  creation tests failed immediately. `authed()`, `moderator()` and `blocked()` now all claim
  `email_verified: true`, because a real password login always carries it — without that,
  `blocked()` would be refused by the *email* check and the blocking tests would pass green
  having verified nothing.

## An unverified email is not a full account

Until 2026-12-22 signing in was almost enough on its own. The site's `/dashboard` really is
closed by its `layout.tsx` — but **a listing page is open to everyone**, and from there a person
whose email was never confirmed booked places, left comments and posted ratings exactly like
anybody else. Only the `/api/property/*` handlers checked, i.e. the mobile app's path; the site's
own server actions did not. The same action was refused from a phone and accepted from a browser.
The app had no check anywhere at all, although `(auth)/login.tsx` carried a comment promising
that "a guard layout will intercept an unverified email" — there was no such layout.

The gate now stands in three layers, and all three are needed:

| layer | covers |
|---|---|
| Firestore rules — `isEmailVerified()` | Bookings and listings, which the client writes to Firestore directly |
| Server — `refusalIfUnverified` in `property/[id]/actions.ts`, plus the `/api/property/*` handlers | Comments, ratings and reports, which the service account writes and the rules never see |
| UI — `useVerifiedGate` in the app, the booking button on the site | Sends the person to the confirmation screen instead of refusing with no reason |

This mirrors how the ban on a blocked person works, and for the same reason: two different write
paths, neither of which covers the other.

⚠️ **The claim lives in the token, so it is up to an hour stale.** Both platforms therefore force
a fresh token the moment confirmation succeeds — the site re-mints its session cookie in
`email-verification-client.tsx`, the app calls `getIdToken(true)` in `refreshUser`. Without that
a person would read "confirmed" on screen while the database kept refusing them. The site had
already fallen into this once: the dashboard bounced them back to the confirmation screen in a
loop.

⚠️ **Presence of the key is checked separately**, exactly as in `isBlocked()`: reading a missing
claim does not yield false, it aborts the rule, and an aborted rule inside `&&` denies.

Listing creation requires confirmation too — the owner's decision on 2026-12-22. Without it the
result was lopsided: an unverified person could not book a place but could advertise one. Only
*new* listings are affected; those already on display stay.

Cost of switching it on, measured in the live database the same day: 296 accounts, 97 unverified
— a third of the platform — but between them **one** listing and **zero** bookings. Nothing live
was taken away.

## Who confirmed their email is not stored in the database

The People section of the moderation panel marks unconfirmed accounts. The flag is **not** a
field in `users/{uid}`, and that is a decision rather than an omission: **Firebase Auth knows it
for every account that exists, including the oldest.** A `accounts:batchGet` read on 2026-12-22
returned 296 accounts with 199 confirmed and not a single "don't know".

A Firestore field would have meant migrating three hundred documents, a rules change (a client
must not be able to write "confirmed" about itself), and keeping it fresh from two apps — all to
hold a copy of something already known. A copy can drift from the original; the original cannot.

`/api/moderation/email-verified` serves it instead: moderator-only, accepting both the site's
session cookie and the app's ID token, returning the full uid → boolean map.

⚠️ **The full map, not a list of the unconfirmed.** The badge is drawn only for unconfirmed
people, so its absence reads as "confirmed". A list alone could not distinguish "known to be
fine" from "nothing known" — and the latter exists: ten profiles in the database are leftovers of
deleted accounts with no Auth record at all. Against the full map the UI sees them missing and
marks them honestly.

⚠️ **A failed lookup is reported, never swallowed.** An empty map would show everybody as
confirmed, which is a lie in the most convenient direction; both clients keep a separate `failed`
flag and print `emailCheckFailed` above the list instead of drawing badges.

There is no green "confirmed" badge. With 199 of 296 confirmed, a mark on every other row stops
reading as a mark; a moderator needs to spot the exception, not to have the norm confirmed.

## Photo storage: four URL shapes, one parser

Photos live in Storage under **the uploader's folder**, not the listing's: `properties/{uid}/…`
and `avatars/{uid}/…`. There is no "listing folder" — once a listing document is gone, nothing
points at its files any more. Both the site and the app upload the same way and store the full
download URL with its token.

The same photo is written to Firestore in **four different shapes**, and every one of them
occurs in production:

| shape | who writes it |
|---|---|
| `https://firebasestorage.googleapis.com/…?alt=media&token=…` | fresh upload, site and app |
| `/api/images/properties/…` | older site writes |
| `https://birklik.az/api/images/properties/…` | **the app, on saving an edit** |
| `gs://…` | legacy |

The third one deserves the emphasis. The app cannot render a relative path — Glide rejects it
with `no scheme was found` — so `withImageUrls` prefixes the origin on read. Saving an edit
writes back what was displayed, and the document drifts to the absolute proxy form.

`storagePathFromImageSource` in `core/src/utils/images.ts` is the canonical parser. Deletion in
the site and in the app both go through it, and until 2026-09-26 it did not know the absolute
proxy shape: not the relative prefix, not a Google host, and `new URL` parsed it fine so the
fallback branch never ran. It returned `null`, and **every caller treated `null` as "nothing to
delete"**. Listings edited on the phone left all their photos behind for good.

### ⚠️ The parser exists in four copies, and they drift

`firebase-functions/` is built as a separate package and deliberately does not pull the `core`
submodule in — an import from there would not compile, and vendoring it would bloat the deploy
archive. So the parser is duplicated, and on 2026-09-27 three of the four copies were behind:

| copy | purpose | state before 2026-09-27 |
|---|---|---|
| `core/src/utils/images.ts` | site + app | current |
| `firebase-functions/src/account/delete-account.ts` | account deletion | **missed the absolute proxy shape** |
| `firebase-functions/src/cleanup/firestore-cleanup.ts` | manual `cleanup:execute` | no prefix check, missed bare paths and `storage.googleapis.com` |
| `firebase-functions/src/cleanup/storage-cleanup.ts` + `storage-orphans.ts` | **collects** references | fine — deliberately permissive |

The last row is a different job and must stay permissive: it decides which files are *not*
orphans, so a missed shape there deletes live photos. The others decide what *to* delete, so a
missed shape there leaks files. **Opposite failure directions — do not unify them carelessly.**

Whenever the URL shapes change, all copies change. There is no test runner in the functions
package; the check is to extract the compiled functions out of `lib/` and run the eleven known
shapes through them.

### ⚠️ The app has to absolutize, and a screen that forgets shows white

A relative `/api/images/...` path is enough for the site — it lives on the same host as the
proxy. The app cannot complete it: Glide rejects the address outright. So every Firestore
document the app turns into a `Property` goes through `withImageUrls` in
`Birklik-mobile/src/lib/images.ts`, which prefixes the origin.

⚠️ That wrapper sits in `property-service.ts` only, and the comment above it warns that *"a
screen that forgets will silently show empty rectangles"*. The moderation panel was that screen:
it reads Firestore with its own query in `moderation-service.ts`, and until 2026-11-12 had no
wrapper at all. Listings stored with the old absolute Storage URL loaded fine, listings stored
with a relative path showed white — which from the outside looks exactly like a bad connection,
and reloading never helps. Avatars in the People tab had the same fault.

**Any new query in the app that returns documents with images must wrap them.**

### ⚠️ Collect the image URLs before deleting the document

`cleanupStalePendingListings` and `cleanupTestData` used to `batch.commit()` the document
deletions and *then* call `deletePropertyImages(id)`, which re-read the document to find its
`images` field. It was always gone by then, the function returned on `!doc.exists`, and the
files were never touched — while the log still reported success. Both now gather the URLs
inside the same loop that stages the delete, and `deletePropertyImages` takes **addresses**,
not an id.

Two rules follow, and both are load-bearing:

- **Never treat an unparsed URL as "nothing to delete".** It is a silent loss. `deletePropertyImages`
  now returns `{deleted, failed}` and counts unparsed addresses as failures.
- **Verify deletion against Storage, not against the document.** The document disappears either
  way, and the function's own counters agree either way — they count what they managed to parse.

## Moderators and Storage

Storage rules allow a delete when the caller owns the folder **or** carries `moderator` in the
auth token — the same custom claim `firestore.rules` already uses. Storage rules cannot read
Firestore, so the claim is the only workable source of truth here; no Cloud Function is involved.

Before 2026-09-26 the owner check stood alone, and removing a photo from someone else's listing
worked **halfway and silently**: the URL left the document, so the photo vanished from the site,
while the file stayed in the bucket — still world-readable by direct link, since
`allow read: if true`. The client logged the refusal and reported success. The weekly
`cleanupStorage` would collect it, but only after 30 days.

## Blocking a person

Apple's guideline 1.2 asks three things of an app carrying user-generated content: a way to flag
objectionable content, published contact details, and **the ability to block abusive users from
the service**. The first two existed — `commentReports` and the contacts page. The third did not,
and a moderator's only tools were deleting one comment or one listing at a time.

There is no user-to-user messaging here, so blocking is a moderator action only: people cannot
reach each other inside the platform, and blocking each other would protect nobody.

**What a block forbids** is posting and talking: creating or editing listings, commenting,
rating and booking. Signing in and browsing stay open deliberately — the person has to be able
to read why and reach support.

### The ban lives in two places, and neither of them is a profile field

```
claim `blocked` in the ID token ──► Firestore rules: listings, bookings
users/{id}.blocked               ──► nothing. It explains, it does not forbid
interactions.ts server check     ──► comments, ratings
```

⚠️ **Both halves are mandatory.** Comments and ratings are written by the service account, which
rules do not apply to **at all** — a ban living only in rules would not stop a blocked person
from commenting for one second. Conversely listings and bookings are written by the client
straight into Firestore and never reach our server, so the server check cannot see them.

⚠️ **A claim, not a document read in the rules.** `get(/users/$(uid)).data.blocked` would cost an
extra read on every listing save and every favourite toggle, for everybody, including people
nobody ever blocked. The claim already arrives with the request and is free — the same mechanism
`moderator` uses.

⚠️ **The price of a claim is up to an hour of lag.** A claim reaches the token when the token is
refreshed, and a token lives an hour. `setUserBlocked` calls `revokeRefreshTokens` so the refresh
happens at once, but an already-issued token survives its hour. So a blocked person may still
create a listing within that window — and that is nearly harmless, because the rules force an
ordinary new listing to be born `pending`, invisible until a moderator approves it. Comments and
ratings have no such window: the server reads the document live.

⚠️ **`'blocked' in request.auth.token` is checked separately, and without it the rule breaks
everything.** Reading a missing key off the token map does not yield false in rules — it raises
an evaluation error, and an error inside an `&&` chain means denial. Nobody except blocked people
has the claim, so the short form `token.blocked == true` would have denied listing and booking
creation to **every normal user**. The rules tests caught it before deployment; in production it
would have looked like "the whole site is broken".

### Listings leave the storefront with a mark

Blocking flips the owner's `active` listings to `inactive` and marks each one `hiddenByBlock`.
Unblocking restores **only the marked ones** and deletes the mark.

⚠️ The mark is what makes unblocking safe. Some of those listings were hidden by the owner long
before the block; without a mark, unblocking would push them back onto the storefront — showing
the world listings the person deliberately kept hidden. The field is deleted rather than set to
`false`, like `boostedAt`, because queries elsewhere select on its presence.

`hiddenByBlock` sits in the owner's forbidden-keys list in the rules alongside `boostedAt`: an
owner who could clear the mark would get nothing back when unblocked.

⚠️ **Paid days keep burning while blocked.** A Premium listing pulled from the storefront still
expires on schedule. Freezing the expiry would be fairer but introduces a second meaning for
those dates, so it was left out deliberately — flagged as a decision, not an oversight.

### What the blocked person sees

The reason, written by the moderator, in their account — `BlockedNotice` on the site, the same
component name in the app, shown on profile, listings and the add-listing screen. Showing the
reason is the platform owner's choice: without it a block looks like a broken site, and the
person calls support with "nothing works".

They cannot hide it. Rules keep `blocked`, `blockedReason`, `blockedAt` and `blockedBy` in the
same forbidden-keys list as `isModerator` — clearing the field would not lift the ban anyway,
but it would produce a caller convinced nobody ever blocked them.

⚠️ Both auth providers build the profile **field by field**, so anything not listed there is
dropped. `blocked` and `blockedReason` are passed through explicitly in each; forget that and the
notice never appears.

### Guards inside the function

`setUserBlocked` refuses to block a moderator and refuses to block the caller. Without the first,
one moderator could switch off another — including the platform owner, after which nobody could
undo it, because the button is moderators-only.

⚠️ `setCustomUserClaims` **replaces** the whole claims object rather than merging into it. The
function reads the existing claims and merges; writing `{blocked: true}` would one day erase
somebody's `moderator`.

Every block and unblock lands in `blockAudit` — who, whom, why, how many listings moved — by the
same reasoning as `tierAudit`: in six months "who blocked this person and what for" must have an
answer. Writes are denied to everyone, moderators included.

Reporting a comment is left open to blocked people on purpose: it is the safety valve, and
repeat reports on the same comment are already rejected.

## Reporting user content: one function, two entry points

Google Play requires an app that carries user-generated content to offer an in-app way to
report it. The app could have written its own report document straight to Firestore, but then
the reason enum, the one-report-per-user rule and the moderation-queue shape would exist twice
and drift apart — exactly the failure the image parser above demonstrates.

So the report follows the path comments and ratings already take:

```
site form ──► reportCommentAction  ─┐
                                    ├─► reportComment()  in  property/[id]/lib/interactions.ts
app modal ──► POST /api/property/report ─┘
```

`reportCommentAction` resolves the session cookie; the route verifies a Firebase ID token and
`emailVerified`. Past that point both call the same function with the same arguments. **App and
site cannot diverge on comments, ratings or reports** — there is one implementation and two
entry points differing only in how the caller is authenticated.

`DuplicateReportError` is part of that contract rather than a generic failure: the route answers
400 with `duplicate`, and both clients say "you already reported this" instead of showing an
error the user would retry forever. The one-report-per-user rule is enforced server-side, so the
app never decides it.

### ⚠️ Proving a new route is deployed

A 401 alone proves nothing — an unknown path behind the same auth middleware can answer 401 too.
Check a deliberately nonexistent sibling path in the same request batch: the real route answers
401 and the control answers 404. Honest 404s only exist because the Workers Paid plan is in
place and no `loading.tsx` sits above the handler; see the deploy notes.

## Why a listing submission failed: the client has to tell us

For five months no listing was created from the mobile app, and nobody knew. The app went
public on 12 November 2026; on 21 November the first person to try — a landlord with seventeen
live listings — failed twice, twenty minutes apart. Reconstructing what happened took two days
and was possible only by accident: his photos had already been uploaded, so the file names and
timestamps in `properties/{uid}/` told the story.

```
May–October   1054 photos uploaded → 0 orphaned   every upload became a listing
November        22 photos uploaded → 22 orphaned   two attempts, both lost
```

The error itself existed nowhere, for three independent reasons, and all three had to be fixed:

1. **A listing is written to Firestore straight from the device.** No function sits between the
   client and the database, so there is no server code that could have logged anything. Rule
   denials are not recorded anywhere readable either — `firebaserules` keeps no per-request log.
2. **`catch {`** — with no binding — in the app's submit handler. The device received a precise
   answer about what failed and discarded it unread.
3. **`createProperty` on the website does the same thing in a different shape**: it catches,
   writes to the *browser's* console and returns `null`. A console we cannot read is as useless
   as a phone we cannot reach.

### `reportClientError`: one function, two entry points

The same shape as comment reports. `firebase-functions/src/diagnostics/report-client-error.ts`
is a callable; the app posts to it directly (`services/diagnostics-service.ts`, plain POST with
an ID token, as `billing-service` already does), the site calls it through `httpsCallable` from
inside `createProperty`. `source` distinguishes them and they cannot drift, because what gets
stored is decided on the server.

Three choices in that function look wrong and are deliberate:

- **App Check is not enforced**, though it is enforced everywhere else in the project. If App
  Check is broken on a device, that *is* the failure we are chasing, and enforcing it here
  would discard exactly the report we came for. The verdict is stored in `appCheck` instead.
- **Sign-in is not required.** "The session expired" is one of the causes being hunted.
- **The function never fails.** Garbage fields, over-quota, write errors — every answer is a
  success with `accepted: false`. A diagnostics channel that can throw would replace the user's
  real error with its own.

The hourly quota (20 per uid, 60 for anonymous) is counted with **two equality filters**
(`owner`, `hour`) rather than a range on `createdAt`, so Firestore serves it from single-field
indexes and no composite index has to be deployed.

Successes are recorded too — the owner's decision on 2026-11-22. Without them there is no
denominator: three failures mean one thing out of three attempts and another out of a hundred.

What is never stored: phone, e-mail, name, listing text, address. The `uid`, the step and the
build number answer every question those would have.

### The code is minted on the device, not on the server

`ELAN-7F3K`, from an alphabet without `I`, `O`, `0` or `1` because people read it aloud down
the phone. It is generated **before the first network call**, so the person sees a code even
when the report cannot be sent — which is precisely the case when the connection is the
problem. An undelivered report is queued in the device's storage and retried on next launch
(`flushPendingReports` in the root layout); without that, we would only ever learn about
failures that happened while the network was fine.

### The actual bug: a watermark drawn by screenshotting a view

Two images cannot be composited in React Native without rendering them; the watermark is
applied by snapshotting an off-screen view (`use-watermark.tsx`). A backgrounded app draws
nothing, so the image never finished loading and an eight-second guard declared the frame
failed — which aborted the whole submission and showed "the listing was not saved, usually it
is the connection". Twenty photos take tens of seconds and people switch apps while they wait,
so this hit every Android user who did.

The guard and the capture now run **only while the app is in the foreground**: leaving pauses
the pipeline, returning resumes it. A failure became a pause.

- ⚠️ **Timers are not a substitute for asking.** A backgrounded Android app has its timers
  frozen too — sometimes. That is why the bug looked random: in the first attempt the guard
  never fired and the upload simply stalled for 2m24s, and in the second it fired.
- ⚠️ **The first frame after returning waits 400 ms, not 32.** The view has just come back on
  screen and needs more than one layout pass; capturing immediately returns a half-drawn frame,
  which is the black-photo bug this file already fought once.
- ⚠️ The dialog now names a cause (`errorLeftApp`, `errorSignedOut`, `errorPhoto`,
  `errorNetwork`, `errorRights`) and blames the connection only when the connection is at
  fault. The old text accused it always, and that is what sent the first day of the
  investigation in the wrong direction.

### ⚠️ One sanitiser must not serve two units

The very first real report (`ELAN-9K66`, 23 November 2026) arrived with an empty `durationMs`,
and the cause was in this file: milliseconds were validated by `count`, whose ceiling of
`100000` is a hundred seconds. The submission had taken 164. So the guard silently discarded
exactly the cases it was built for — a short submission rarely fails, a broken one hangs for
minutes. Durations now go through `millis` (ceiling one hour); `count` stays for photo counts.

The same report also carried the lesson that made the field worth having: it named the step
(`photos`), the photo (`8/20`), the device (Galaxy S23 FE, Android 16), the build (21) and the
code — `[storage/unknown] The server has terminated the upload session`. That is a
client-side Storage failure, and **nothing on the server can repair it**: the phone uploads
straight to Storage, no function stands in the path. The repair lives in the app
(`uploadOne`) and reaches people only with a new build. Reports also now carry `retries` and
`retryCode`, so the next one says whether the repair held.

### The log line has to be readable without opening the entry

Two faults were found the first time anyone actually read this log in anger. The entry was
emitted with `logger.error('…', fields)`, and that call synthesises an `Error`: twenty lines of
`firebase-functions` stack landed in the record and the step, the version and the device sank
into them. And `device` and `osVersion` were not in the line at all — they were in the stored
record, so learning that the phone was a Galaxy S23 FE on Android 16 took a separate query
against Firestore, which is exactly what a log exists to avoid.

Now `logger.write` is used — it emits what it is given and nothing else — and the `message` is
one human sentence, readable in the console with the entry collapsed:

```
[ClientError] ОТКАЗ · ELAN-9K66 · app/android 16 · v1.0.16 (21) · SM-S711B ·
шаг photos 8/20 · 164с · СВЁРНУТО · storage/unknown: The server has terminated the upload session
```

The fields are still attached underneath for filtering. ⚠️ The code is not repeated: Firebase
already prefixes its own message with `[storage/unknown]`, and joining the two naively read
`storage/unknown: [storage/unknown] …` on every line.

## Push to a phone: three platforms, three blocks, and iOS had none

`sendPushToUser` sends one FCM message per device token. The message carries a separate block
per platform, and **a missing block is silent** — which is how iOS went without notifications
for as long as the app has existed.

```
data        общее тело; из него веб рисует уведомление сам (public/sw.js)
android     блок с notification → рисует система телефона
apns        добавлен 2026-11-22; без него iPhone не показывал НИЧЕГО
webpush     заголовки и вид для браузера
```

FCM treats a message as displayable only if it has a top-level `notification` **or**
`apns.payload.aps.alert`. There was neither, so for iOS every notification was a data-only
message — and iOS does not display those: no banner, no sound. The app cannot step in either;
it has no incoming-message handler at all, only token registration, so the system is the only
thing that draws. Android never noticed because its own block answers it, and the web draws its
own. Two platforms out of three worked, so nothing looked broken.

The owner confirmed it live on 2026-11-22: a booking arrived on Android and not on iPhone. The
APNs key itself was fine — a dry-run send against all 91 live tokens produced no auth error.

### The sound lives on the channel, not in the message

⚠️ **From Android 8 the `sound` field of a message is ignored.** The sound comes from the
notification channel, and channels are created **on the device** — here in
`MainApplication.kt` of the app, in native Kotlin, because notifee would be a whole native
module for two calls while `android/` is hand-maintained anyway.

```
booking     три ноты, вибрация в два толчка   хозяину жилья: его деньги, его гость
moderation  две ноты, один толчок             копия для присмотра
```

- The server picks the channel from `forModerator`, **not** from `type`: both notifications are
  deliberately `type: 'booking'` so one screen can render them.
- Every other notification type gets **no** channel and stays on FCM's fallback with the system
  sound. That is not an oversight: nobody chose sounds for them, and filing them under
  "Rezervasiyalar" would lie to the user in their phone's settings.
- ⚠️ **Channel settings are frozen at first creation.** Re-creating with the same id changes
  nothing — Android gives that control to the user permanently. A different sound needs a new
  channel id (`booking_v2`), and everyone who already installed the app keeps the old one.
- ⚠️ Channel ids must match the server's `android.notification.channelId`. If they drift, FCM
  draws in its fallback channel — system sound, no heads-up — **and reports no error**.
- `IMPORTANCE_HIGH` is what makes it pop up with sound; one step down it lands silently in the
  shade, which is what the fallback channel was doing all along.
- `AudioAttributes` must say `USAGE_NOTIFICATION`, or the sound is routed to the media stream
  and a phone with music muted plays nothing.

### iOS: time-sensitive, and a custom sound named per channel

`interruption-level: time-sensitive` is sent already — it breaks through Focus and Do Not
Disturb and needs no permission from Apple, only the
`com.apple.developer.usernotifications.time-sensitive` entitlement, declared in `app.json`.
Before the first iOS build the entitlement was absent and iOS simply ignored the field, so
sending it early cost nothing.

`aps.sound` carries `<channel>.wav` — the same name that Android uses as its `channelId`, so one
name answers for both platforms. On iOS the sound is a **file inside the bundle** and the message
can only name it; the file gets there through
`plugins/with-ios-notification-sounds.js` in the app repository, which runs inside `expo prebuild`
on the EAS builder and adds it to Copy Bundle Resources. Without a channel the sound stays
`default`, exactly as a channel-less Android notification stays on the fallback channel.

- ⚠️ **A wrong name surfaces nowhere.** Per Apple, a missing sound file falls back to the system
  sound — the same shape of failure as a mismatched `channelId`. Only an ear on a real phone
  can confirm it.
- ⚠️ **Builds older than the sound have no file.** The server names the sound for everyone, so
  1.0.15 and below keep the system sound. Deliberate: the server cannot tell versions apart —
  `users.fcmTokens` holds token strings and nothing else.
