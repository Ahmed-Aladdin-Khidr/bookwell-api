# Patient contact, office appointments and clinic queue candidate

Dependencies: SDK PR34, immutable contract4278cf6bede10a6fb95750ad766119e68683de42 (0.19.0). This backend PR does not enable public AI, publish apps, change provider keys, remove attestation registrations or deploy production migrations.

Patient reservations occupy their time immediately and snapshot the required reviewed name/phone. Staff projections use that snapshot, with an explicit legacy account-contact fallback. Contact never joins patient/public queue responses or the model tool registry.

Current clinic owner/office assistant can confirm a booking ahead, confirm physical arrival by matching the supplied phone, reject an unarrived reservation with manual phone follow-up, and add clinic-owned office appointments/walk-ins. Matching a phone never creates or claims a Firebase identity. Reviewed replacement is a single SQLite transaction, preserves original cancellation/history and rolls back if the replacement fails. Arrived people cannot be replaced.

Owner-only arrival/managed policy and office Move next use current membership, a queue revision and transactional intent history. Only confirmed-present waiting people can move; active consultations are not interrupted. Regular and office patients share anonymous counts, private source-qualified paging and clinician availability. Only the assigned current practitioner can start/complete a consultation; a clinician cannot simultaneously serve a regular and office visit.

Validation17December2026:456Node tests pass. All migrations apply in isolated local D1 with a clean foreign-key check. Tests include legacy migration preservation, required contact, contact snapshot/profile-edit isolation, identity/clinic/role checks, revoked writes, retry races, replacement rollback, same-phone independent records, mixed queue paging, stale queue revisions, physical-arrival timestamps and cross-source consultation exclusion. No real provider dispatch or remote database change in these tests.

Release limits: web/native UI integration and final acceptance are pending. Clients must send the0.19 required contact and desk-phone fields; older0.18 booking/check-in requests missing them fail validation. Coordinate the final web/APK availability and backend cutover; do not relax the phone requirement to silently accept an older client. AI-assisted staff booking remains the documented unsupported BW-ACC-05 case; manual office commands are not AI tools. No SMS verification or automated follow-up calling is implemented.

Legacy compatibility: reception can capture an absent or noncanonical legacy phone (and absent name when supplied) on a legacy scheduled clinic booking during physical check-in. The snapshot stays clinic-scoped; the global account is unchanged. An existing canonical phone must still match; older formatting is normalized for comparison, and current membership, appointment day, practitioner and write guards all remain enforced.
