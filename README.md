# Calendar Ops

Calendar Ops is a personal calendar service built on the Schedule-X calendar engine. Each account has its own private calendars and events. The product lives in `platform/`; the upstream calendar packages and documentation remain a separate part of this repository.

## Product

- Multiple personal calendars with names, colours, and visibility filters.
- Day, week, month, and list views.
- Time-zone-aware timed and all-day events, descriptions, locations, and finite daily, weekly, or monthly repeats.
- Search, event editing, moving, and resizing.
- Read-only share links for selected calendars. Each link can show event details or only busy blocks, can expire, and can be revoked.
- Installable mobile web app with a responsive interface.
- Offline event creation, editing, and deletion using IndexedDB and a mutation outbox. Changes sync when the connection returns, with revision checks and conflict resolution.
- Optional two-way Google Calendar sync. Choose calendars, map them to local calendars, and manually import or export changes.

There are no tutor, student, lesson-management, payment, or school-administration workflows in the new product. Public registration is disabled by default and can be enabled with `CALENDAR_PUBLIC_REGISTRATION=1`. Public viewers use share links and cannot edit events.

## Local development

Requires Node.js 22.13+ and npm.

```bash
npm ci
npm --prefix platform run build
export CALENDAR_ADMIN_USER=owner
# Use a unique password of at least 12 characters.
read -rs -p "Owner password: " CALENDAR_ADMIN_PASSWORD; echo
export CALENDAR_ADMIN_PASSWORD
npm --prefix platform start
```

Open http://127.0.0.1:4173. The first run creates the owner and a default calendar. The default SQLite file is `platform/data/calendar.sqlite`. Bootstrap credentials are not used to overwrite an existing account.

## Deployment

Run the Node server behind an HTTPS reverse proxy with persistent storage for SQLite. Configure:

- `CALENDAR_ADMIN_USER` and a long, unique `CALENDAR_ADMIN_PASSWORD` on first start.
- `CALENDAR_ORIGIN` to the exact public origin, for example `https://calendar.example.com`.
- `CALENDAR_SECURE_COOKIE=1`.
- `CALENDAR_PUBLIC_REGISTRATION=1` to allow users to create isolated accounts. New passwords must contain at least 12 characters with secure cookies enabled.
- `CALENDAR_DB` to the SQLite file path. Relative paths are resolved from `platform/`.
- `HOST=0.0.0.0` when the app runs inside a container; the default bind address is loopback.
- `PORT` to the port exposed by the hosting environment.

### Google Calendar

Google sync is optional. Enable the Google Calendar API in Google Cloud, create an OAuth Web client, and add this exact authorized redirect URI:

```text
https://calendar.example.com/api/google/callback
```

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_TOKEN_ENCRYPTION_KEY`. Generate the encryption key with `openssl rand -hex 32`. The key must remain stable; changing it requires reconnecting Google. Google sync is initiated manually and covers events from 180 days in the past through 730 days in the future.

## Data migration and privacy

Back up the SQLite file before upgrading. On startup, existing non-cancelled lessons are copied once into an ordinary `Импортированные события` calendar for the owner. Tutor/student identities and payment metadata are not copied. Legacy tables are retained for rollback, and non-owner sessions are invalidated.

Public share links are bearer credentials: anyone with a link can view the selected calendars until expiry or revocation. Keep them private. Busy-only links do not return event titles, descriptions, or locations.

Offline snapshots are stored in browser IndexedDB and are not encrypted against other users of the same device or same-origin scripts. Avoid offline mode on shared devices. Clearing local browser data does not delete server records. Calendar and sharing settings require an internet connection; event changes can be queued offline.

This is a single-process, single-instance deployment using SQLite. User accounts have separate calendars, events, and share links. Do not mount the same SQLite file into multiple app instances. Back up the database regularly.

## Checks

```bash
npm --prefix platform run check
npm --prefix platform run lint
npm --prefix platform test
npm --prefix platform run build
```

Platform CI also runs desktop and mobile Cypress smoke tests. Library CI remains separate.

## Repository layout

- `platform/server.mjs`: Node HTTP API, SQLite persistence, account authentication, public sharing, and Google Calendar integration.
- `platform/src/`: responsive Preact/Vite application and IndexedDB offline store.
- `platform/public/`: service worker, manifest, and app icons.
- `packages/`: Schedule-X calendar engine, plugins, and themes.
- `website/`: upstream documentation and demo.

The original Schedule-X project is copyright Tom Österlund (2023–present). See [LICENSE](LICENSE) and [upstream](https://github.com/schedule-x/schedule-x). This repository retains the upstream MIT license.
