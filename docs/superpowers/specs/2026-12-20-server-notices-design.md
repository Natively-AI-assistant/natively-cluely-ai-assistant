# Server notices: in-app messages sent from the server

Date: 2026-12-20
Status: draft, awaiting approval (builder check done; Evin answered audience groups, per-customer results, per-device limits)

## Why

Evin wants to put a message in front of chosen users at a time he picks, without
an app release: a limited sale, a new version, a privacy change, anything. Every
message is different, so the app must not hard-code any message type. He chooses
who sees each one (paid or free, which plan or pack, and so on).

It is meant to last: built the way established in-app messaging systems are
(Firebase In-App Messaging, Braze, Firefox's messaging system, server-driven UI
at Airbnb), so later needs (A/B tests, conversion tracking, new triggers, new
block types) fit without rework.

Messages are made and sent by Claude Code on Evin's request, through protected
admin calls on the Natively API. There is no admin web page.

## Goals

- A message is a card in the launcher, in the permissions card's frame (fixed
  600 × 440, `GenieModal`, pours up from the bottom edge, window dimmed).
- The server decides everything inside the card by arranging known pieces
  (blocks): text, pictures, buttons, colours, alignment, spacing.
- Evin chooses the audience, start and end time, how often it may show, and when
  in the app it shows.
- Lowest reasonable server cost: one check a day per install by default, almost
  free when nothing changed.
- Evin can ask how many people received a message, saw it, clicked each button,
  or closed it.
- Older apps never break on newer messages.
- Nobody but Evin can make a message appear, even with access to the server.

## Non-goals (v1)

- No admin web page. Claude Code is the composer.
- No corner or small size. Centred card only.
- No live push connection.
- No translations (the format leaves room for them).
- No messages in app versions older than the release that adds this.
- No messages outside the launcher (overlay, tray, OS notifications).
- A/B variants, holdout groups and conversion tracking are designed into the
  format now (below) but built later, when first needed.

## Anti-goals (a failure even if it works)

- **Remote code.** The server can never run code in the app. No HTML, CSS
  strings, scripts or `eval`. The app draws only block types it knows.
- **Forged messages.** A message that is not signed with Evin's key is never
  shown, whatever the server, CDN or network says.
- **Popping up uninvited.** A message never brings the launcher forward, never
  opens during a live meeting, and never interrupts a card that is already open.
- **Leaking one audience's message to another.** The server decides who
  qualifies; an install only receives messages meant for it. (The app is open
  source, so a message sent to an install can be read by that install.)
- **Tracking through pictures.** Pictures load only from our own storage, and
  their bytes are checked against the signed message.
- **Ignoring "Usage statistics".** With it off, messages still show, but no views
  or clicks are reported and no install id is sent.
- **Breaking old apps.** A message an app cannot fully draw is not sent to it.

## Approaches considered

- **A. Server decides who qualifies; app fetches and shows locally (chosen).**
  The Firebase In-App Messaging and Braze model: the app fetches the messages it
  qualifies for (Firebase at most once a day; Braze at session start), then
  shows them when a trigger fires, with frequency limits applied on the device.
  Keeps targeted offers private, reuses identity the app already sends, cheap.
- **B. Signed bundle on a CDN, app decides who qualifies.** The Firefox model:
  near-zero server cost and the server learns nothing about users, but every
  message and its targeting rules become public, including offers meant for some
  customers only. Rejected: works against choosing exactly who sees what.
- **C. Buy (Intercom, Braze, PostHog feature-flag payloads).** Intercom and Braze
  are priced per user and render desktop messages as HTML (the remote-code risk).
  PostHog payloads would need customer plan data copied into PostHog and put a
  vendor under a core surface. Rejected.

Within A, Evin rejected a 15-minute check in favour of a daily one, and a live
push connection as cost without benefit (a message only shows when the launcher
is in front anyway).

## The model: message, campaign, trigger

As in Braze and Firebase, three things are kept apart:

- **Message**: what the card looks like (blocks and style).
- **Campaign**: who receives it, when it runs, how often it may show, its
  priority, and (later) its variants and holdout.
- **Trigger**: the moment in the app it may show.

A campaign holds one message in v1 (several when variants arrive).

## Delivery

- **When the app checks:** at app start and when the launcher is shown or
  focused, and only if `now >= nextCheckAt`. No background timer.
- **Interval set by the server:** every response carries `next_check_after_s`
  (default 86 400). Evin can change it (for example 3 days, or a few hours before
  a sale) with no release. The app clamps it to 1 hour … 7 days.
- **Cheap "nothing new":** the response carries an ETag; the app sends
  `If-None-Match`; an unchanged answer is a `304` served from an in-process cache
  of live campaigns (invalidated on any campaign change; across server processes
  via a short cache lifetime or the existing cluster bus).
- **Sent ahead of time:** a campaign may be delivered before `starts_at`; the app
  holds it until then. Once `ends_at` passes the app deletes it, shown or not.
- **Free ride for paying users:** authenticated API responses carry
  `x-natively-notices: <version>`. When it differs from the app's, the app checks
  at once, ignoring `nextCheckAt`. No extra requests. Free and own-key users rely
  on the daily check. The version includes test campaigns, so a new or edited
  test reaches the tester within about 10 minutes; other keyed apps then
  re-check and get a cheap `304` (accepted, controller ruling 2026-12-21).
- **Stopping a campaign:** it disappears from the next answer; apps that already
  hold it drop it at their next check. For something urgent, the version header
  reaches paying users within minutes. (A campaign can also be given a short
  `ends_at` from the start.)
- Rough load: 20 000 installs × 1 check a day ≈ 0.23 requests a second, mostly
  `304`s.

## Identity and audience

The check sends what the app already sends to the API
(`nativelyIdentityHeaders()` in `electron/services/nativelyIdentity.ts`: Pro
licence headers, plus `x-natively-key` or `x-trial-token`), the install token
when "Usage statistics" is on, the app version, the platform and the renderer's
schema version (below). The server resolves who the caller is from its own
records, never from claims in the body, in the style of
`natively-api/lib/funnelIdentity.js` (read-only lookup, own cache, does not count
as key use).

Audience rules (all optional; none means everyone). Groups as Evin chose them:

- **Pro app licence** holders (yearly or lifetime), with or without an API key
- **API plan or pack** holders: plan or pack (names from
  `natively-api/lib/plans.js`), billing period (monthly, yearly, lifetime), and
  status (active, cancelled, expired)
- **Trial, running** and **trial, ended** (from the signed trial token; an ended
  trial is still that trial)
- **Free**: no licence, no key, no trial
- **Uses own API keys**: a yes/no flag the app sends (the server cannot tell
  these users from free ones otherwise); it can be combined with any group
- build: official or unofficial (from the app's build kind); campaigns target
  official builds unless they say otherwise
- platform: darwin, win32
- app version range
- country (server-side, `lib/geoCountry.js`)
- include list of keys or install ids (one customer, a small group, or Evin's
  own install for a test) and an exclude list

AND across fields, OR within a field. The audience is checked again at every
check: when an answer no longer lists a campaign the app holds (the person bought
the offer, their plan changed, the campaign stopped), the app drops it. A
purchase changes the identity headers, which triggers a check straight away, so a
sale stops showing to someone who has just bought it. Free users with "Usage statistics" off can
be reached as a group, not one by one.

## Message format: versioned blocks

A message is JSON: card style plus an ordered list of blocks. The format has a
**schema version** (an integer, starting at 1).

- The app's renderer declares the highest schema version it understands; the
  check sends it.
- Each message declares the schema version it needs. The server sends a campaign
  only to apps whose renderer meets it. This is how a new block type ships: a new
  app release raises its schema version, and only those apps receive messages
  using the new block.
- As a second guard, an app that meets a block it does not know, or a value that
  fails validation, does not show the message at all (no half-drawn cards) and
  reports `render_failed`.

Schema 1 blocks:

- `eyebrow`, `heading`, `text` (plain text; inline bold and links are a builder
  decision, but no markup language)
- `list` (bullets)
- `price` (amount, optional struck-through amount, optional period)
- `countdown` (to a time, usually `ends_at`)
- `divider`, `spacer`
- `image` (from our storage only, with alt text and the sha256 of its bytes)
- `buttons` (one or more; label, style primary | secondary | plain, action)
- layout: `side_panel` (picture or colour, 40 % width, inset as in the
  permissions card; `position` right, the default, or left, mirrored) or none
  (text takes the full width)
- type choices (added 2026-12-21, schema 1 grown in place before any release):
  `size` sm | md | lg on `eyebrow`, `text`, `list`, `price`, `countdown` (md =
  the original look); `heading` keeps md | lg | xl and takes `weight` light
  (default, like the other launcher toasters) | bold; `eyebrow` is a plain small
  line by default, `caps: true` for spaced capitals (the countdown label too,
  2026-12-22). Any other value fails validation, so a typo fails at signing.
- height (2026-12-22): a picture panel keeps the full 440; a colour panel or
  none sizes the card to its words, 260 to 440, buttons 34px under the last
  block; overflow past 440 is cut with a fade above the buttons.
- entrance (2026-12-22): the launcher toasters' own (toasterMotion.ts). The
  genie pours the card out whole; with reduced motion there is no genie and
  each block and the button row fade in one after another. The side panel has
  no entrance of its own, as on the extension card.

Card style: background, text colours, accent, alignment, spacing, with separate
values for light and dark theme. Colours as hex or rgba, sizes from a fixed
scale. The server validates on create; the app validates again before drawing.
Each palette must suit its theme (2026-12-22), since the buttons and the X keep
the theme's inks: light background luminance 0.40 or more, dark 0.08 or less;
text and muted 4.5:1 on it, accent 3:1 (PALETTE_LIMITS, noticeSchema.mjs).
Signing refuses a palette that misses; the app draws that theme's default
palette instead.

Frame 600 wide, at most 440 tall (exactly 440 with a picture panel): the builder picks the overflow rule; the on-device test
(below) is where an overflowing message is caught before going live.

**Button actions:** `open_url` (https only, opened in the default browser
through the app's existing safe external-open path) or `open_app` (a fixed list:
a Settings tab id from `SETTINGS_NAV_ORDER`, the update screen, the Plans tab)
or `dismiss` (added 2026-12-21: only closes the card, recorded as `closed` with
the button's id, like the X; for "Not now"). A button may be marked
`retires: true` (for a dismiss button: "Don't show again"). Close and Escape
always work and record `closed`.

**Pictures:** uploaded to our own storage when Claude makes the message; the app
loads pictures only from that origin, checks each file's sha256 against the
signed message, and fetches them when the campaign is received so the card opens
without delay (as Braze does).

## Signing

- Evin's signing key (Ed25519) stays on his Mac, outside the repo. The app ships
  the matching public key (a list, to allow rotation: current and next).
- Claude signs each message and its client-side campaign fields (id, schema
  version, blocks, style, picture hashes, `starts_at`, `ends_at`, trigger,
  frequency limits, priority) when Evin approves it. The server stores the signed
  envelope as-is and cannot change it without breaking the signature.
- The app verifies before storing and again before showing. Unsigned or badly
  signed: dropped and reported (`signature_failed`).
- Audience rules are not signed: they never reach the app, and the server is the
  one applying them.
- **Revoking a key:** a message signed with the next key permanently retires the
  current key in that app (stored on the device), so a leaked key stops working
  in installed apps as soon as they receive anything signed with the next one. A
  new release then ships a fresh "next" key.
- **Tests:** a test is signed too, with a signed `test_install_ids` list; an app
  shows a test message only if its own install id is in that list. A leaked test
  envelope therefore shows nowhere else. On the tester's device a test's limits are
  counted per signed version (so each edited, re-signed test shows again; an
  unchanged payload signs to the same version, so bump issued_at to re-show
  it), and a test skips the global cap and does not start it (review fix
  2026-12-21).
- **What signing does not cover:** the audience. Someone with server access could
  send an already approved campaign to a wider audience until its signed
  `ends_at`. They could not change a word, picture, link or date in it, nor make
  a new one. Accepted: keep `ends_at` short for offers.

## Triggers and frequency (on the device)

- **Trigger:** v1 has one, `launcher_shown` (the launcher is in front and the card
  queue is free). The field exists so later triggers (`meeting_ended`,
  `app_updated`, `nth_launch`, `checkout_abandoned`) need no format change.
- **Card queue:** a new card id (proposal `server_notice`) in the onboarding
  orchestrator (`src/lib/onboarding/orchestrator.ts`) and card policy
  (`src/lib/cards/cardPolicy.mjs`). It skips the 72-hour promo budget and the
  day-one rule, but keeps the single-slot rule, the 60-second spacing between
  cards, and never shows while `meetingActive`.
- **Per device** (Evin's choice): all limits and retirements are kept on the
  device. One customer with a Mac and a Windows PC may see a message on each.
- **Per campaign:** shows once by default; `max_shows` and `gap_hours` allow
  repeats. A `retires` button ends it; a close counts as one showing.
- **Global cap:** at most one server message per install per `global_gap_hours`
  (server-set, default 24), like Firebase's one-a-day default.
- **Order:** priority, then earliest `ends_at`.
- **Next to the existing promo cards:** a server message does not spend the
  72-hour promo budget, but no promo card shows within 24 hours of a server
  message, and no server message within 24 hours of a promo card, so nobody gets
  both on the same day. Onboarding and survey cards are unaffected.
- Received campaigns and their history live in the main process (userData), next
  to the card ledger.

## Results

- Stored **per customer** (Evin's choice): each event carries the resolved key id
  or install id, so stats can be split by audience and conversion tracking is
  possible later. The privacy page gets one line saying which in-app messages a
  customer was sent, saw and clicked is recorded, and why; that line goes live
  before the feature does.
- Events: `received`, `shown`, `clicked` (with button id), `closed`,
  `retired`, `render_failed`, `signature_failed`, each with campaign id, variant
  id (later), and the caller's identity as resolved by the server.
- Sent through the existing telemetry relay, so the "Usage statistics" switch and
  the install token apply unchanged.
- Admin stats per campaign: counts by event, by audience field, and by day.

## Designed now, built later

- **Variants and holdout:** a campaign may carry several messages with weights
  and a holdout percentage. The server assigns a variant deterministically from
  hash(campaign id + install id or key id); installs without an id get a local
  random bucket. Events already carry `variant_id`.
- **Conversion tracking:** "bought within N days of seeing it", by joining
  purchases (Dodo webhooks) to `shown` events by key or install.
- **More triggers**, **translations** (per-language text inside the message),
  **new block types** (via the schema version).

## On the server (natively-api)

- Tables for campaigns (id, status draft | live | stopped, signed envelope,
  audience, created/updated) and events, or events through the existing
  telemetry tables.
- Public `GET /v1/notices`: identity headers, schema version, ETag,
  `next_check_after_s`, `global_gap_hours`; rate-limited like other public
  routes.
- Admin routes behind `checkAdminSecret`: create, update, audience count, start,
  stop, list, stats, settings (check interval, global gap).
- `x-natively-notices` header on authenticated responses.

## Making a message (Evin + Claude Code)

1. Evin says what he wants, to whom, and when.
2. Claude builds the message, uploads any picture, and creates the campaign as a
   draft with an audience count.
3. Claude shows a preview (a dev harness rendering the real card from the JSON,
   light and dark), then sends a test to Evin's own install so he sees it in the
   real app.
4. Evin says yes; Claude signs and starts it. Evin can stop it any time.
5. Afterwards Claude reports the results.

## Builds

- The feature lives in the public app code (not `premium/`), so privacy and
  update messages also reach unofficial builds that opt in by audience.
- Development and agent launches (`!app.isPackaged`, `npm run dev:agent`) do not
  call the production `/v1/notices` unless an explicit env variable points them
  at a server, so tests never record events against real campaigns.

## Constraints

- macOS and Windows: no native parts, but launcher focus and show events, the
  meeting state and the card queue must be checked on both (CLAUDE.md). Physical
  Windows verification before release.
- natively-api tests touch production: run only targeted tests.
- natively-api deploys via `railway up`.

## Left to the builder

- Exact JSON schema, limits (block count, text lengths) and the overflow rule.
- File locations for the renderer, the store and the server module.
- Cache invalidation across server processes.
- Table names and migration numbers; events table versus telemetry tables.
- Storage choice for pictures (one origin, allow-listed in the app).
- How the preview harness and the signing script are run, and where the signing
  key is kept on Evin's Mac.
