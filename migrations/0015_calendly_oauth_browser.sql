-- Short-lived browser callback staging, not a connected provider grant.
ALTER TABLE calendly_oauth_attempts ADD COLUMN browser_binding_hash TEXT CHECK(browser_binding_hash IS NULL OR length(browser_binding_hash)=43);
ALTER TABLE calendly_oauth_attempts ADD COLUMN sealed_code TEXT CHECK(sealed_code IS NULL OR(json_valid(sealed_code) AND length(sealed_code)<=24000));
ALTER TABLE calendly_oauth_attempts ADD COLUMN callback_at INTEGER CHECK(callback_at IS NULL OR callback_at>=created_at);
