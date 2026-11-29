# Calendar Ops architecture

## Decisions

Keep the Schedule-X fork intact as the calendar engine. Add an independent product directory rather than changing published package names or the upstream docs. Node.js is already the library toolchain and is consistent with the TutorFlow direction. Use SQLite for the single-instance MVP to avoid requiring PostgreSQL or Redis to run; plan a PostgreSQL-backed service before multi-school or multi-instance deployment.

The visual direction is monochrome, restrained geometry, ample whitespace, compact navigation, and responsive calendar/day layout. The board is date-grouped cards. This is a coded interpretation, not a pixel reproduction of a brand reference.

## Security boundary

The server is the authority for identity, invite roles and lesson writes. Students and tutors can only query lessons in which they participate; administrators manage all lessons and can assign students to tutors. Tutors can create or change only their own lessons with assigned students; assigning a student through an admin-created lesson is automatic. Tentative lessons reserve both participants’ time; cancelled lessons release it. Existing scheduled lessons migrate to confirmed, keeping IDs and audit history. Assignment removal is not yet exposed. One-time invite redemption and conflict detection run in SQLite write transactions. Audit changes are persisted, not yet exposed in UI. Sessions are stored as hashes and expire in 24 hours. No hardcoded production credentials. Login throttling is per process/IP, suitable only for local MVP; add trusted proxy rate limits and production security review before public launch.

Offline mode is read-only. Opt-in stores personal schedule data in browser localStorage, which is not encrypted against local users or same-origin scripts. Service worker caches only static resources. Logout clears snapshots; offline logout cannot revoke a remote session until online, so on shared devices offline caching must remain disabled. An offline snapshot may outlive access revocation until reconnect. No offline edits or automatic write replay.

## Next milestones

1. Extend browser E2E to offline, DST, access revocation, and failure scenarios (basic desktop/mobile and invitation smoke test included). Production deployment, monitoring, rate limits, secure recovery.
2. PostgreSQL + organizations/memberships, tenant isolation, tutor-level permissions, recurrence and availability; preserve the versioned API.
3. Signed, short-lived, audience-bound embed sessions, origin allowlist and explicit frame policy; integration contract and webhooks.
4. Offline edits only after versioning, idempotency, conflict-resolution and safe account switching are implemented.

## Payments, lesson types and availability

Payment and receipt flags are manual and independent of lesson status; no real payment or document verification. Audit records include changes. Existing lessons migrate to regular/unpaid; review historical payments. Trial lessons use a violet background; both types default to 60 minutes. Availability is date-specific and tutor-owned. Admins can read all slots and derived free segments; students cannot access availability. Subtract non-cancelled bookings using UTC half-open intervals. Admin scheduling outside availability is allowed; double-booking remains forbidden. Weekly recurrence and offline availability editing are not implemented.

## Calendar workspace update

Account registration permits six-character passwords even with secure cookies (longer passwords remain recommended). New one-time invitations and claim codes are six case-sensitive URL-safe characters; existing unexpired long codes remain accepted. Reusable schedule links and sessions retain long tokens. Only admins can create or assign students; tutors cannot claim unassigned students or access the unassigned roster. Admins edit student descriptions and subjects. Existing subjects migrate to unspecified; the current subject is displayed on lessons. The first future availability interval is required in the tutor UI, with later edits available. Calendar zoom is stored per browser and UTC offsets are calculated from each date. Payment and lesson type are independent; public schedule links continue to omit payment data. Production rate limiting and stronger credentials remain recommended.

## Workspace permissions and lesson subjects

Tutor languages are explicitly set by an admin on an invitation or existing tutor profile. The server validates the subject against the selected tutor for new lessons or changes of tutor/subject. Existing lessons can be edited without revalidating an unchanged subject, to preserve history after language changes. Student descriptions are returned only to administrators and assigned tutors, not to student or public schedule responses. A lesson's language is independent from the student's current subject. Existing tutors have an empty language list until configured. Only tentative and confirmed are shown; historical completed entries display as confirmed, cancelled/no-show entries are excluded from UI and counts, and deletion is audit-preserving cancellation. Elapsed lessons are an inference from end time, not evidence of attendance.


## Notifications and Telegram

The browser bundles Toastify.js 1.12.0 locally under `src/vendor/` (MIT license); toast messages use escaped text, a top-right position and the existing app theme. The server persists Telegram links, one-use hashed deep-link tokens, received update IDs and an outbox in SQLite. The webhook checks `X-Telegram-Bot-Api-Secret-Token`, rejects non-private link attempts, and deduplicates Telegram update IDs. Event lifecycle notifications are queued inside the same transaction as the lesson change. Reminder rows are scheduled from each lesson's `reminder_minutes`, carry a signature of the event's time/participants/status, and are cancelled or replaced when that signature changes. A single-process worker claims due rows with a lease, retries transient Bot API failures, and drops stale reminders. `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, and an HTTPS webhook URL are deployment-only configuration.
