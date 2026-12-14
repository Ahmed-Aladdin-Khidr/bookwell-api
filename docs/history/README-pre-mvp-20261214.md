# Historical implementation snapshot — superseded14December2026

This is the pre-launch README preserved for technical history. Its prototype, disabled-production, pending-feature and old-domain statements are historical, not current setup or release status. Use the repository root README and current source/configuration.

# Bookwell backend

Independent JavaScript backend with a standard Request/Response core, a Node.js development server and a Cloudflare Workers deployment entry point. Free production storage is the dedicated Bookwell D1 database. Firebase Authentication remains the identity provider.

Run `npm test` and `npm start`. Health, Firebase verification, D1 accounts/profiles, private clinic workspaces and owner-managed staff invitations are implemented. Tests use injected adapters and synthetic identities; production account writes remain disabled. The foundation is deployed at https://api.booking.aladdinpop.com/v1/health with dedicated D1 storage; no WordPress records have been migrated and account writes are disabled.

Features are organized as accounts, clinics/staff, appointments, queue and consultations. The separately versioned bookwell-sdk OpenAPI contract is the client boundary. React and native Flutter consume reviewed, pinned generated clients. Do not log bearer tokens, patient data or form contents. Never replace live storage until migration, concurrency, access and rollback checks pass.

The deployed product-event collector uses strict categorical validation, bounded request sizes, DNT/GPC opt-out, hashed sessions, idempotent D1 writes and 30-day cleanup. This feature pins the shared generated contract to commit5864c80c8efa8bf05de977d2c80e17dd82fa321e (0.6). The production adapter requires both a dedicated D1 binding and Cloudflare rate limiter, failing closed when either is unavailable. Scoped synthetic D1 acceptance verified collection and exact-ID cleanup; actual emitted/received platform acceptance remains a release requirement. Tutorials need highlight/Next/Back/Skip/replay with accessible focus, EN/AR and start/step/skip/completion events, independently implemented in React and Flutter.

Rate-limit deployment follows [Cloudflare’s documented binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/): unique namespace, 60-second window, initially60 event batches/IP/location. This is an approximate abuse guard, not a global billing cap. Never persist the IP with event rows. The dedicated D1 migration includes optional bounded tutorial action/step, idempotent event IDs and30-day retention.

## Firebase identity verification

The auth feature verifies RS256 ID-token signatures with `jose` using a fixed Google JWKS endpoint, the exact Bookwell issuer/audience, expiry, issued/authentication times, subject and supported Google/password provider. It returns identity only; token role/clinic claims never grant access. Unverified emails stay subject to the server verification gate. See [Firebase’s verification requirements](https://firebase.google.com/docs/auth/admin/verify-id-tokens).

The Worker additionally performs a current-account lookup against the fixed Google accounts:lookup endpoint after JWT verification, with a five-second deadline and no redirects/cookies/cache. UID/email must still match, disabled/deleted/revoked sessions fail closed, and current email verification cannot inherit an old claim. Provider outages produce a categorical retryable503, not an exposed provider error. Positive lookups are not cached. The existing project’s public `FIREBASE_WEB_API_KEY` must be configured; an absent/malformed key fails closed. No admin key or paid service is introduced.

Synthetic liveness tests are not production lifecycle acceptance. Real-provider deleted/disabled/revoked and changed-email checks, the exact public-key project/restrictions, D1 tombstones and migration/rollback must be accepted before enabling account writes. The dedicated D1 adapter is wired behind the disabled launch gate; WordPress records remain authoritative.

## Durable account/profile feature

The D1 adapter registers verified Firebase UIDs idempotently, keeps email-matching identities separate, preserves edited profile fields across sign-in, and stores validated EN/AR name/phone/language updates. A hashed deleted-identity marker blocks stale-token recreation. The Node HTTP adapter forwards real POST/PATCH bodies to the same core used by Workers. Intake enforces media type, byte size and a read deadline; errors stay categorical.

This is not a production cutover. Worker account storage requires `ACCOUNT_API_ENABLED=true` in addition to the dedicated database and applied migrations. It defaults off while the existing WordPress/MySQL data remains authoritative. Clinic memberships/domain operations, real-token/liveness/revocation acceptance, data migration/rollback and per-platform analytics are still release gates. Clinic memberships are read only from the authenticated account’s persisted membership rows; never enable writes against an incomplete migration.

Browser access uses an exact origin allowlist: `https://booking.aladdinpop.com`. The shared handler answers route-specific preflights for Authorization and Content-Type, includes CORS on authentication errors, and rejects other browser origins before account/event handlers. It does not use cookies or credentialed CORS. Native requests without an Origin header still require the same bearer verification and membership checks. Local tests may inject an explicit origin list; never add wildcard or reflected origins for deployment.

## Deployment

The pinned Wrangler configuration targets only personal account `0a5d47483e3cd5cbe0cd31f6b93fbd48`, Worker `bookwell-api`, dedicated D1 `bookwell-api`, and custom domain `api.booking.aladdinpop.com`. Workers.dev and preview URLs are disabled. `npm run build:check` verifies isolation and bundles the Worker without deployment. `npm run deploy:ci` applies versioned D1 migrations, deploys, then runs `npm run smoke:deployed`. The first rollout keeps `ACCOUNT_API_ENABLED=false`; enabling it requires a separate migration/acceptance change. Cloudflare request logs are disabled to avoid recording private request context.

Automatic production builds must target protected `main` only, run `npm test && npm run build:check` before `npm run deploy:ci`, and use Cloudflare-managed build credentials. GitHub checks also bundle the Worker on every PR. A failed live smoke test marks deployment unsuccessful; it does not automatically roll back schema changes. Use `wrangler rollback <verified-version-id>` for code rollback, retain additive schema compatibility, and never revert production data by deleting a database. No Cloudflare Worker is involved in the separate WordPress social-preview header repair.

## Private clinic workspaces

Verified accounts can create a clinic with a name, valid IANA timezone and stable requestId. Clinic creation and its server-owned practitioner/owner membership run in one D1 transaction. Repeating the same owner/requestId returns the same clinic; a different payload returns an idempotency conflict, without overwriting it. Another account cannot claim or list that workspace. New clinics are excluded from the public directory until a future explicit owner publishing flow. Appointments, queue and consultations remain separate pending features. These operations share the disabled production account gate.

## Staff invitations and offboarding (contract0.3)

Owners can page through staff and invitation metadata, create email-bound practitioner/receptionist links, revoke links and remove staff. Acceptance requires the verified intended email and one account identity; matching-email identities do not share redemption. Membership and acceptance commit atomically. Replaying an accepted token cannot overwrite a newer role or restore a removed membership. Offboarding revokes both accepted and pending links for that clinic while preserving other clinics and the account itself. Patient memberships are excluded from the staff directory.

Links expire72hours after creation. Clients share tokens in URL fragments and POST bodies, never query strings or analytics. Creation sends no email. D1 stores only a SHA256 token hash; the private token is derived by HMAC from an invitation identity and server-only INVITATION_LINK_KEY, so same-request retries can return the same link without plaintext token storage. The key was generated directly into the exact API Worker's Cloudflare secret store, not source or GitHub. Wrangler requires it before deployment. To rotate, use a reviewed secret update and revoke pending links when invalidation is intended; old issued links remain hash-verifiable until expiry/revocation, while replaying their creation after key rotation reports link unavailable and requires explicit reissue. Revoking a link alone does not remove existing staff access; removeStaff is the access-removal operation.

Browser preflights and actual dispatch use one route registry, with bounded path IDs and pagination. Production account/staff writes remain disabled until migration/identity acceptance. The standalone backend feature uses reviewed SDK0.6.0 commita583c9cb9f867fa667cc4afdb113153612a9b1c7. Directory client integrations consume that version in their own feature PRs.

Concurrent role grants follow server-issued invitation order: an older invitation cannot replace a newer accepted role, regardless of crypto/network completion order. The staff migration gives invitations a monotonic internal sequence; the public UUID and private-token wire format remain unchanged. Both concurrent and deterministic reverse-order regressions cover this boundary.

## Recipient invitation preview

Verified recipients can inspect the actual clinic/role/expiry before accepting through a body-only token. Preview grants no membership and rejects expired/revoked links, removed issuer authority, other identities and offboarded accepted membership. Both preview and acceptance routes have live deployment checks for authentication, methods, CORS and forbidden query tokens.

## Owner-published clinic directory

Public GET `/directory` and `/directory/{slug}` expose only explicitly published summary/profile projections, independent of authentication. New clinics are private. Owner-only GET/PATCH `/clinics/{clinicId}/directory` manages a separate public profile; publishing requires complete explicit details and `confirmPublic=true`. Withdrawal immediately removes public discovery while retaining the owner's private draft. Public contacts are never inherited from account records.

Profile writes and the single clinic publication flag commit in one D1 transaction. Owner authority and deleted-identity guards are checked inside those writes. Public rows are strictly projected and schema-validated; staff, patients and appointments are excluded. Default pages contain12 summaries, maximum50, with bounded bilingual specialty/location filters. API JSON stays no-store/noindex; later public frontend pages need their own metadata. No availability or verification badges are invented.

Migration0005 is applied by the normal protected-main deployment. Owner writes still share ACCOUNT_API_ENABLED=false until account/migration acceptance. Anonymous reads may return an empty directory; no synthetic clinics are automatically published.

The analytics collector accepts the shared0.5 categorical directory/publication/team vocabulary. DNT and Sec-GPC opt-outs bypass storage and rate limiting. Clinic identifiers, slugs, tokens and entered filter values remain rejected; this does not activate account writes.

## Private account request limits

Before account activation, production also requires two edge bindings:120private requests/minute per hashed client IP before Firebase lookup, and30mutations/minute per hashed verified UID before body parsing/database access. Missing bindings fail closed; missing Cloudflare IP never falls back to forwarded-for. Denied requests return429/Retry-After60; limiter failures return503. Public directory/health, CORS preflights, disabled accounts and analytics retain their separate policies. No rate-limit identity keys enter D1 or analytics.

Cloudflare counters are approximate and local to each Cloudflare location, not a strict global quota: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ (checked12December2026). This is abuse protection, not appointment concurrency control or completion of real identity/migration acceptance. Account writes remain disabled.

## Appointment availability

Authenticated GET/POST `/clinics/{clinicId}/slots` and DELETE `/clinics/{clinicId}/slots/{slotId}` manage deliberate clinic/video availability. Owners can assign current practitioners; other practitioners create or cancel their own slots, receptionists can read their clinic, and patients have no private availability access. Writes recheck membership and identity tombstones within the SQL statement. Atomic insertion rejects overlapping active slots for the same practitioner across clinics and preserves stable idempotency results; adjacent slots remain valid.

Public GET `/directory/{slug}/availability` returns upcoming open slots only for published clinics and current, non-revoked practitioners. Labels are explicitly supplied with publication consent rather than inherited from account names. Public projections omit staff account IDs, private profile values, patients and bookings. UTC epoch millisecond instants, a 90-day creation horizon and bounded chronological cursor pages keep the wire format explicit.

Migration0006 adds slot storage and offboarding triggers: removing or demoting a practitioner, or permanently tombstoning their identity, cancels open slots. Rejoining cannot republish those old slots. Booked slots cannot be withdrawn through availability cancellation; appointment cancellation and staff handover are separate workflows. Public responses are independently schema-validated, malformed cursors fail safely, and all bindings are parameterized.

The protected-main pipeline applies this additive migration and checks public reads and private disabled-account guards without creating clinic/account/slot records. `ACCOUNT_API_ENABLED=false` remains mandatory until real identity and migration acceptance. Slot management/booking client screens and end-to-end acceptance remain separate work.

## Patient-owned booking (contract0.7)

Verified accounts book public upcoming availability with explicit consent for the clinic team to access their profile/contact details. They list, inspect and cancel only their own appointments. Caller-supplied patient IDs, roles, statuses or replacement contact values are rejected. Public directory/availability responses continue to expose no booking or patient records.

Migration0007 persists durable appointment records with deliberate public clinic/location/contact and practitioner snapshots. A single SQL INSERT, its slot-claim/membership triggers and the active-slot unique index commit atomically: the losing patient never gains membership. Existing owner/staff roles are preserved. The write also rejects overlapping active patient appointments across clinics and rechecks current publication, practitioner membership, identity tombstones and the public snapshot version. Matching request retries return the original current record, including cancelled state; changed input conflicts.

Cancellation rechecks ownership and state inside the update. It cannot overwrite a consultation-start race or reopen a subsequent booking by another patient. Only a still-future slot for a current practitioner reopens; otherwise it is withdrawn. Directory withdrawal and the old demo's24hour expiry never erase patient-owned records. Offboarded practitioners appear unavailable in retained private history so the patient can contact the clinic for handover.

Actual SQLite races/rollback, strict projections, consent/ownership, bounded pagination, CORS/write limits and the Node HTTP adapter are tested. No production booking records are created by deployment smoke checks. Account writes remain disabled pending real identity/migration acceptance. Reception check-in, queue, notifications, consultations and both consumer booking interfaces remain separate unfinished feature work.

## Patient arrival and reception

Contract0.8 adds an explicit patient arrival request and a separate receptionist/owner check-in confirmation. Arrival does not check the patient in. Both require deliberate physical-presence input and the booked clinic's local calendar day; video admission is separate. First timestamps are immutable across retries, and cancelled/completed appointments cannot be revived. Guarded writes recheck clinic roles, assigned practitioner and patient revocation.

Private schedule pages are bounded to seven days/50 records. Receptionists and owners see their clinic, practitioners only their assigned appointments; patients/outsiders are denied. Minimum consented patient contact fields use a separate strict staff response, and are never returned in public availability or patient-owned appointment projections. A post-query grant check discards contact rows if the reader's role changed during the query. Revoked patient identities are excluded from staff contact responses.

Migration0008 is additive and preserves pre-arrival cancellation behavior. Tests cover actual SQLite migrations, clinic-local/DST boundaries, private projection/isolation, consent, retry timestamps, cancellation/offboarding/revocation races, pagination and HTTP/CORS. This is infrastructure for the next client feature: account activation, real identity/deletion/migration acceptance, queue, notifications and video remain gated. No new production appointment writes are enabled here.

## Platform administration (0.9; activation held)

The platform API has its own server authority and stays separate from clinic roles. Every request uses the existing live Firebase verifier; clinic ownership/email/client claims never grant stakeholder access. `PLATFORM_ADMIN_ENABLED=false` is checked by deployment verification. Enabling it later requires the personal verified Firebase UID in encrypted `PLATFORM_ADMIN_UIDS` (JSON array), stable random server-only `PLATFORM_AUDIT_HMAC_KEY` (at least32characters), working private/write rate limit bindings, and separate deployed acceptance. Never put either secret or a personal UID in source, logs or analytics. The ordinary account-write gate remains unchanged.

Migration0009 preserves owner publication preference and existing care. Platform pauses independently hide directory/detail/availability and guard the atomic new-booking INSERT. Audit insertion and moderation state commit in one SQLite transaction through a trigger; stale versions conflict, identical retries replay their original result without undoing later changes, and audit records are append-only. Operational overview exposes aggregate counts and bounded clinic/audit pages; it has no patient/staff contacts or provider credentials. Actor keys are HMAC pseudonyms. Retain the audit key securely; rotation changes actor pseudonyms and must be planned.

Private routes: GET `/platform/access`, `/platform/overview`, `/platform/clinics`, `/platform/audit`; PATCH `/platform/clinics/{id}/moderation`. Production activation, EN/AR admin UI and all-platform admin analytics/runtime acceptance still remain. A merged backend feature is not an active public admin product.

## Live queue and physical consultations (0.10.1; account activation held)

Public queue reads return only clinic-wide current physical waiting/in-consultation counts, server generation time and a15second refresh recommendation. Patient arrival alone does not join the queue. Live-verified patients can privately read only their own clinician-scoped queue position; positions are not promised waiting times. Private status/counts/position share one SQLite snapshot and are discarded after identity revocation. Withdrawal/platform pause hides public queue data while preserving existing private care. Overnight consultations remain in current occupancy until completed.

Only the current assigned practitioner can confirm start/complete; ownership/reception alone does not grant that permission. Migration0010 enforces one active consultation per clinician across clinics, immutable ordered first timestamps and terminal-state preservation. Retry reads current state without reopening completed/cancelled work. Normal owner offboarding or invitation-based demotion cannot strand an active session; membership/invitations remain unchanged until it finishes. Server-computed staff-only canManageConsultation helps clients show controls without guessing from names or ownership. Patient/public responses and mutation bodies never include it.

Private routes use the same live Firebase verifier, no-store/CORS and pre-body limits as other account operations. Public reads create no guest identity. API account/admin activation remains disabled. See QUEUE-ACCEPTANCE.md for implementation evidence and remaining client/deployed launch gates.

Private notification inbox0.11: typed appointment events and recipient rows are committed in the appointment transaction. Live-recipient reads and explicit immutable read acknowledgement are scoped to current patient/staff permissions. `NOTIFICATIONS-ACCEPTANCE.md` records database/HTTP evidence and remaining client/push/launch gates. No free-form patient messages or external notification URLs are accepted. Production account/admin activation remains disabled.

The server-only [Calendly security foundation](../../docs/CALENDLY-OAUTH-SECURITY.md) provides PKCE and tenant/purpose-bound encrypted secret envelopes. It does not enable OAuth callbacks, provider connections or booking synchronization; those require persistent one-time attempts, live authorization and separate acceptance.

## Optional clinician Calendly connection

The0.14 backend implements bearer-authenticated connection settings, browser-bound PKCE consent staging, fresh explicit completion, encrypted token persistence, single-use refresh leases and durable revocation. Only the current clinician can manage their own connection; ownership/reception rights alone grant no access. Provider errors never change a Bookwell appointment. Credentials, codes, cookies and provider identity never enter product telemetry.

`CALENDLY_CONNECTION_ENABLED` defaults tofalse independently of account activation. Keep it off until personal sandbox credentials, real browser consent/return, React/native settings and platform analytics acceptance pass. `CALENDLY_CLIENT_ID`, `CALENDLY_CLIENT_SECRET` and a dedicated32-byte hex `CALENDLY_TOKEN_KEY` are server-only secrets; never put them in clients, source or logs. Existing encrypted records require a tested key migration before rotation. No automatic booking mirroring, webhooks, patient sharing or outgoing invitations are implemented by this connection feature; they remain a separate consented feature.

Minute maintenance processes at most three revocation jobs, bounds retries and clears expired authentication attempts/old command receipts. It never deletes clinic bookings. See docs/CALENDLY-CONNECTION-FLOW.md for implementation and remaining acceptance.

## Supported push (gated)

SDK0.15 private push operations, encrypted installation capabilities and a durable role-checked notification outbox are implemented behind `PUSH_ENABLED=false`. Payloads contain generic EN/AR update text only. See [push acceptance](../../PUSH-ACCEPTANCE.md) for security, delivery semantics, local runtime proof and required browser/Android/provider acceptance. Production signup remains gated pending core migration and release acceptance; a green backend build is not a public launch.
