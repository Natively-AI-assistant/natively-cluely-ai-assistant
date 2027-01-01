# Christmas theme for the launcher

Date: 2026-12-23. Owner: Evin. Status: waiting for Evin's approval.
Mockup: "A. Evergreen night", green button, in https://claude.ai/artifact/5XD3NGRHGehXZrRjFB3XTG
(source of the art: `~/natively-xmas-theme`).

## Why

A seasonal edition of the app: red, green and gold, the feature card as a Christmas card with trees and
bells, and snowfall, "without overcrowding and affecting visibility".

## Decided by Evin

- Design A, Evergreen night.
- Start Natively is green, using the green the app already has. No red or gold button.
- The grey area behind the cards stays the app's own grey, with no tint.
- It shows automatically until 6 January, with a switch in Settings to turn it off.

## What changes on screen (launcher only)

| Part | Today | With the theme |
|---|---|---|
| Feature card | light-arc artwork | fir clearing at night with no snowy ground (Evin, 2026-12-23), lit tree on the left, gold bells on a red ribbon on the right, light snowfall |
| Calendar card | violet curtain, violet meeting banners | crimson curtain, crimson banners, gold time and countdown |
| Start Natively | blue | green (emerald-400 / emerald-500 / green-600) |
| Meeting ongoing | green | blue (sky-400 / sky-500 / blue-600), so the two states still differ |
| Undetectable switch in the header | periwinkle | green |
| Wordmark | plain | the dot of the "i" is a small gold star |
| Grey area | #151515 dark, #EBEBF0 light | same grey, a few snowflakes falling |

Unchanged: header, search, meeting list, "What's New" pill, slide texts, links and order, every other
screen, and the live overlay. Nothing festive or moving appears during a call.

## Approaches

1. **A seasonal layer on the launcher (chosen).** One date-and-switch check, one art component, one snow
   component, one stylesheet. Each touched component picks its Christmas values when the check says yes.
   Small, and with the theme off the app renders exactly what it renders today.
2. **A full app theme** beside Light and Dark. Recolours every screen, including Settings and the overlay.
   Far more to check, and it would reach live calls. Rejected.
3. **Controlled from the server**, so it can be switched without a release. Needs new API work, and this
   version needs an app release anyway. Rejected for this year.

## Behaviour

- **Dates:** on from 1 December 2026 up to the end of 6 January 2027, by the computer's own clock. Fixed
  dates, like `src/lib/lifetimeSale.mjs`, so it does not come back by itself next year. Checked when the
  launcher opens and when it gets focus.
- **Switch:** Settings, General, directly under Theme: "Christmas theme". On by default, applies at once,
  remembered on this computer (`localStorage`). The row disappears after 6 January.
- **Snow:** CSS only (transform), three depths, about 50 flakes in the grey area. It never covers the
  meeting list and never takes clicks. It holds still when the launcher is not the focused window and is
  not drawn while a meeting is running, so it costs nothing during a call.
- **Reduced motion:** with the system setting on, snow, bells and tree lights are all still.
- **Bells:** swing for about 5 seconds, then rest, on a 9 second loop.
- **Feature card:** the hover zoom is off with the theme, because it would crop the star and the bells.
  The tree stays at the left edge and the bells at the right edge at any card width.

## Builder's calls

- New: `src/lib/xmasTheme.mjs` (dates), `src/hooks/useXmasTheme.ts`, `src/components/xmas/` (scene, snow,
  stylesheet), `src/UI_comp/xmas/curtain-crimson.jpg` (about 24 KB).
- Changed: `Launcher.tsx`, `FeatureSpotlight.tsx`, `UpcomingCalendarCard.tsx/.css` (through its existing
  `--cal-*` tokens), `NativelyWordmark.tsx` (optional ornament, off for its other users),
  `SettingsOverlay.tsx`, and the translations (es, pt, ru, zh, ja) for the new Settings row.
- No new package, no main-process change, no new IPC.

## macOS and Windows

Renderer only: the same code runs on both, with no platform branch. Windows still needs a look on a real
machine for font widths (Segoe UI) and smooth snow.

## Checks before it is called done

- Tests: the date window (first and last minute), the switch, theme off renders today's launcher, reduced
  motion, and "Meeting ongoing" never sharing the Start colour.
- Screenshots of the real launcher through the dev preview, without starting the app: all six slides, both
  themes, calendar linked, empty, loading and not linked, a narrow window.
- Text contrast on both cards measured, at least 4.5:1 for body text, and no text touching an ornament.
- Type check, renderer build, component and lib tests.

## Not included

The website, the extension, app icon, sounds, the overlay, and the release itself.
