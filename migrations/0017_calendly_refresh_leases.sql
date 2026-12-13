-- A consumed refresh token is never retried after an uncertain or expired lease.
ALTER TABLE calendly_connections ADD COLUMN refresh_nonce TEXT CHECK(refresh_nonce IS NULL OR length(refresh_nonce)=36);
ALTER TABLE calendly_connections ADD COLUMN refresh_started_at INTEGER;
ALTER TABLE calendly_connections ADD COLUMN refresh_lease_until INTEGER;
