# Live queue and physical consultation acceptance

Contract0.10 defines new operations; it does not activate a queue service or publish an app. Keep queue, notification and video feature releases separate. No guest Firebase identities.

## Projections and day boundaries

- Public GET /directory/{slug}/queue returns only current clinic-local-day physical waiting/in-consultation totals and server generation time. No names, contacts, appointment IDs, patient lists, per-person tickets or medical records. Only current owner-published/non-paused clinics; the same publication guards as directory/availability apply.
- Private GET /me/appointments/{id}/queue requires current live verified ownership. Existing care remains readable after withdrawal/pause. Others' records are404. Role/identity changes discard late results and private cached UI immediately.
- Public counts are clinic-wide; own position is within the assigned clinician's queue on the appointment's clinic day, ordered by first staff check-in timestamp then appointment ID. Patient arrival requests alone never join the queue. Position is null before check-in, after consultation starts, in terminal states, outside the appointment day or during clinician handover. Do not present the position as a promised waiting time.
- Clinician-in-consultation is a boolean, never another patient's identity. Counts and own position come from one consistent database snapshot. DST/UTC midnight, cross-clinic clinicians, cancellations, offboarding, identity tombstones and platform pause races need real SQLite tests. Queue status vocabulary must stay compatible with PatientAppointment.

## Consultation transitions

- Only the current assigned practitioner can start/complete a physical consultation. Reception and owner privileges alone cannot grant clinical transitions. Recheck membership, patient/practitioner liveness and assignment in the atomic write, not just in a preceding read.
- Start requires a same-clinic-day physically checked-in appointment. No simultaneous consultation for a clinician, including another clinic; an atomic constraint must prevent racing starts. Complete requires an existing owned in-consultation record; an overnight session can still finish.
- Confirmation bodies are exact boolean consent objects. No client status, actor/patient IDs, replacement clinician, notes, diagnosis or timestamps. First started/completed timestamps are immutable. Matching retries return current state; later completed/cancelled records never move backwards. Unknown/ineligible transitions return safe conflicts/permissions.
- Immutable transition timestamps and any active-clinician uniqueness field need an additive migration that preserves existing bookings, check-in/cancellation triggers and timestamps. Do not fabricate historical completion times.

## Client freshness and analytics

- First release uses explicit foreground polling with server refreshAfterSeconds15, bounded timeouts, visibility/background suspension, cancellation on navigation/UID change and backoff on failures. Show updated time and a clear stale/error/retry state; do not label stale data as current. Refresh when returning to foreground. No persistent private queue cache.
- Public browsing is bearer-free; private ownership uses the generated client with current identity. No raw paths, IDs, provider errors, contacts, positions or health data in analytics. Measure fixed view_queue/refresh_queue/start_consultation/complete_consultation actions, outcomes, duration, abandonment and opt-out during pending reads/writes on web, Android and iOS.
- EN/AR/RTL, screen-reader live updates without repetitive announcements,44px controls, enlarged text, reduced motion and independent mobile/desktop performance checks. Do not jump scroll/focus on every refresh or erase useful UI during transient failures.
- Public release needs API SQLite/HTTP/security acceptance, actual React browser/mobile gates, both Flutter emulators, deployed privacy/analytics acceptance and full launch readiness. Notifications and video admission remain pending separate implementations.

Staff UI access0.10.1: the optional `canManageConsultation` flag is server-computed from the current viewer's practitioner membership/assignment and clinician availability. Missing is false. This lets an owner viewing all appointments distinguish their own clinical work without exposing internal clinician IDs or guessing from names. Show physical transition controls only for a clinic appointment with this flag true and the appropriate state. The flag grants no server authority and must never be submitted in transition bodies or analytics.

## Backend implementation evidence

Implemented here: public and private projections use a single SQLite statement for status/counts/position, with post-read identity checks. ClinicQueue always describes the clinic's current calendar day; an ongoing overnight physical consultation remains part of current occupancy until completion. Waiting positions require today's booked clinic day and current assigned practitioner. No estimated waiting time is invented.

Migration0010 preserves old appointment states and unknown historical timestamps, backfills only a known active clinician assignment and fails conflicting legacy simultaneous sessions for explicit reconciliation. New operational timestamps are immutable and ordered. Current-owner offboarding and invitation-based demotion wait until an active consultation finishes; failed attempts preserve both membership and invitation state. Security revocation at the identity/storage layer still denies transitions immediately.

`npm test` includes actual SQLite concurrency, shared clinic/clinician ordering, withdrawal/pause, ownership/liveness, role/assignment/cancellation races, DST/midnight gaps/skipped dates, overnight completion, migration rollback and real Node HTTP/CORS/pre-body guards. `npm run build:check` verifies isolated deployment and both disabled activation flags. The no-write deployment smoke includes all new routes. React/Flutter queue/clinical controls, deployed analytics and full launch acceptance remain separate; source merge does not enable patient writes.

Staff presence queue0.10.2: GET /clinics/{clinicId}/queue returns current pending arrivals, physically checked-in patients and ongoing consultations (including overnight) in one aggregate/row SQLite snapshot. Pending arrivals never inflate public waiting counts. Owners/reception see clinic patients; other practitioners see only assigned patients. Responses have bounded canonical cursor pagination, current server-computed clinical capability, no-store HTTP headers and a post-read membership/liveness recheck. Regression coverage includes empty totals, role scopes, pending/confirmed distinction, pagination, overnight completion and revocation after the read. Full backend suite:182 passing tests; deployment dry run passes with both activation flags false.
