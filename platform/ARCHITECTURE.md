# Calendar Ops — personal calendar

Calendar Ops is a personal calendar service with isolated accounts. The Schedule-X fork remains the calendar rendering engine; the product in `platform/` is deliberately independent of the upstream library packages.

## Product scope

- One private account owns multiple named, coloured calendars.
- Events support time-zone-aware timed and all-day dates, descriptions, locations, colours, and finite daily/weekly/monthly repeats.
- Day, week, month, and list views are available.
- Calendar visibility is selected locally; calendars are private by default.
- Public share pages are read-only, token-protected, and can include a selected set of calendars. A share can expose event details or only busy blocks, and can be revoked.
- Google Calendar uses OAuth 2.0 authorization-code flow with PKCE. OAuth initiation is a same-origin POST protected by the Origin check. The owner selects external calendars and maps each to a local calendar. Calendar lists are paginated. Sync imports remote changes and pushes local changes. Events are reconciled by modification timestamps; an ETag precondition prevents blind overwrites.
- The service worker caches only the application shell and static assets. IndexedDB stores an owner-scoped snapshot and an idempotent mutation outbox. Event creation, editing, and deletion can be queued offline. The server checks event revisions; conflicting edits are surfaced for explicit resolution.

## Data and migration

SQLite is the single-instance persistence layer. Sessions are stored as SHA-256 hashes and expire after 30 days. Passwords use scrypt. Calendar-share tokens and OAuth state are stored as hashes. Google OAuth tokens are encrypted with AES-256-GCM using `GOOGLE_TOKEN_ENCRYPTION_KEY`.

The old tutor/student/lesson tables are not part of the new API or interface. Existing non-cancelled lessons are copied once into an ordinary `Импортированные события` calendar owned by the existing administrator account. The import omits tutor/student identities and financial metadata. Legacy tables are retained in SQLite for rollback/audit; no old records are deleted.

## Deployment

- Node.js 22.13 or newer is required for `node:sqlite`.
- Set `CALENDAR_ADMIN_USER` and `CALENDAR_ADMIN_PASSWORD` for the first start.
- Use HTTPS in production and set `CALENDAR_ORIGIN` to the exact public origin.
- Google sync is optional. Configure a Google OAuth Web client, add `/api/google/callback` as an authorized redirect URI, and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_TOKEN_ENCRYPTION_KEY`. The token encryption key must remain stable; changing it requires reconnecting Google. Set `HOST=0.0.0.0` when running inside a container; the default bind address is loopback.
- Put the SQLite database on persistent storage and back it up regularly. This MVP is a single-process, single-instance deployment; do not share the SQLite file across multiple app instances.

## Privacy and limitations

- Public links are bearer credentials: anyone with the URL can view the selected calendars until expiry or revocation. Keep links private.
- Busy-only links do not return event titles, descriptions, or locations.
- Offline snapshots live in the browser's IndexedDB and are not encrypted against other users of the same device or same-origin scripts. Avoid offline mode on shared devices. Clearing local data does not delete server records.
- Offline event changes are revision-checked on reconnect. A conflict requires choosing the local or server version.
- Google sync covers events from 180 days in the past through 730 days in the future. Recurring Google events are imported as individual occurrences in that window. Local repeat creation creates separate events.
- Google sync is initiated manually; no background server worker or push notifications are required.
- Public registration is disabled by default and can be enabled with `CALENDAR_PUBLIC_REGISTRATION=1`. Each account can access only its own calendars, events, and share links. Legacy tutor/student accounts and their sessions are no longer active; their old rows remain in SQLite for rollback. Public viewers do not need accounts and cannot edit shared calendars.
