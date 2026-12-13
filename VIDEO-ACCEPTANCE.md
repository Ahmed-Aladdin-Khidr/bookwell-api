# Scheduled video backend acceptance

API0.12 uses the reviewed SDK8b5796439004f3685d3b95121c00c1c185542b2b. Scheduled video appointments can request a private waiting session15minutes before their start through15minutes after their end. Waiting requests expire within15minutes. Only the current assigned clinician admits; admission rotates the epoch and atomically moves the appointment into consultation. The existing global clinician occupancy index prevents overlap with physical or other video consultations. Video admission does not fabricate a physical check-in.

Verified identity, current patient ownership/clinician assignment, membership and tombstones are rechecked. Reception and administrative ownership do not grant media access. SDP offers belong to the clinician; answers belong to the patient. Both participants can send ICE after their local description. Signals are immutable, sender-scoped, idempotent by exact client ID/body and limited to256messages/512KiB per session,64KiB per UTF-8 payload. JSON and WebRTC semantics are independently validated. Only the opponent's signals are returned.

Ending an admitted call records the actual consultation end and removes all signaling. It records a call ending, not a medical outcome. Timeout/revocation cancels active video rather than inventing a successful completion. Waiting withdrawal does not cancel the booking. Admission is limited to one hour and the appointment's time window. Minute cron cleanup handles idle expiry/revocation; analytics retention stays on its existing daily cron. Existing appointment/inbox records remain retained; no media is stored.

Default connectivity is direct WebRTC with free STUN. No TURN billing or external relay provider is activated. Restrictive-network and real-provider/physical-device acceptance remain unproven. Camera/microphone acquisition and track stopping must be implemented in the clients; this backend does not grant local media consent.

## Evidence

- Full Node suite and deployment dry run, with account/admin activation flags stillfalse.
- SQLite migration/identity/role/epoch/traffic/busy/cancellation/timestamp tests, including membership/tombstone/assignment changes immediately before admission and membership loss before signal insertion.
- Real loopback Node HTTP tests: verified bearer, exact CORS, no-store/noindex, strict query/body limits, write-rate denial and minute scheduled cleanup without participant traffic.
- Chrome receipt `private/bookwell-hosting/video-api-media-v1` in the personal workspace: two synthetic peers negotiated through actual API endpoints backed by isolated SQLite, decoded3video frames, exchanged3ICE messages, denied nonparticipants and returned only opponent signals. End left0signals and the video appointment completed; all tracks/peers and the fixture server stopped. Receipt records implementation hashes, not raw SDP or network addresses. Firebase verification was synthetic; this does not prove live Google/Firebase acceptance.
- A separate final semantic-compatibility receipt records the formatted validator hash and generated Chrome SDP/ICE acceptance.

All fixtures use synthetic accounts and generated canvas/audio media. No production records, personal cameras, external ICE providers or billing were touched. React/native video UI, on-demand clinic requests, video-specific notifications, deployed analytics, cross-network and final release checks remain pending. This feature does not enable production account writes or publish an app release.
