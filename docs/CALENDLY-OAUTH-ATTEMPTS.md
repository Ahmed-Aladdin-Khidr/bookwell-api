# One-time Calendly authorization attempts

Depends on the Calendly security foundation (API PR30). This server-only D1 adapter adds no public endpoint or provider request and leaves account flags unchanged. A later generated-contract integration must call it after normal Firebase token verification and provide the existing readUser/assertActive helpers.

Only a current practitioner/dentist in an unpaused clinic can begin or consume their own attempt. Ownership, receptionist and patient roles do not confer this permission. State is random; only its digest is indexed. The verifier is encrypted with clinic/practitioner/purpose binding. No patient fields or provider tokens are introduced.

Beginning an attempt atomically rechecks live membership and the deleted-identity marker in INSERT SELECT. At most five unexpired, unconsumed attempts may exist per clinician across clinics. The exact provider URL and ten-minute expiry are returned; plaintext verifier and state digest stay server-side. Expired rows do not count against the limit. Expired/consumed-row bounded retention cleanup remains required before enabling this publicly; there is no claim of a completed production integration.

Consumption uses one guarded UPDATE WHERE RETURNING statement, checking the same actor/clinic/identity, expiry, role, clinic pause state and current revocation marker. Concurrent callbacks yield one verifier at most. The row is consumed before decryption and the service reauthorizes after the mutation; corrupt envelopes or changed authorization cannot be retried into a provider token exchange. Wrong actor/clinic attempts cannot burn another clinician's state. Do not log the URL, state, verifier or envelope.

Real SQLite tests exercise concurrent consumption, cross-tenant/actor access, owner/receptionist exclusion, expiry boundary, paused clinics, deleted identities, concurrent attempt limits and role/revocation changes immediately before SQL execution. All migrations must also pass isolated local D1 validation before merge. D1 supports guarded conditional RETURNING transitions: https://developers.cloudflare.com/d1/sql-api/sql-statements/

Provider code exchange, denied callback handling, key rotation, refresh-token serialization, encrypted connection persistence, disconnect/revoke, scopes, webhook validation, consented booking outbox and generated React/native settings remain separate work. A valid attempt grants no patient access or automatic booking. No credentials have been created or live invitations sent.
