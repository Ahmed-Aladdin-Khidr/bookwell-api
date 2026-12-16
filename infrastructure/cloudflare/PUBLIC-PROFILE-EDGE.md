# Public clinic profile lookup compatibility

A real signed-APK campaign acceptance on16December2026 found that the uninstalled app reached WordPress downloads, but its server-side public profile check failed. Cloudflare returned403/error1010 to nonbrowser public GETs; the owned zone's Browser Integrity Check was on. The browser's public API request succeeded.

The configuration rule disables only Browser Integrity Check for GET of one public `/v1/directory/{slug}` path segment on `api.bookwell.aladdinpop.com`. It excludes nested availability/queue routes, private endpoints, writes and all other hosts. The API still validates the public slug/current publication state. Zone-wide BIC stays on. No user-agent substitution, identity, token, permission, App Check, billing, cache or WAF-managed-rule change.

Apply through the existing owner-verified Cloudflare browser queue only. Require no pre-existing http_config_settings ruleset before creation; otherwise stop for reconciliation. Read back the exact expression/action/bic value and the global setting. Retain before/after IDs and independently recheck the normal WordPress endpoint. Rollback removes only the recorded rule ID, never a whole ruleset containing concurrent rules.

Official references, checked16December2026:
- https://developers.cloudflare.com/waf/tools/browser-integrity-check/
- https://developers.cloudflare.com/rules/configuration-rules/settings/
- https://developers.cloudflare.com/rules/configuration-rules/create-api/
- https://developers.cloudflare.com/ruleset-engine/rules-language/functions/

A rule deployment alone does not prove campaign acceptance. Record actual installed, absent-app download and withdrawn-profile checks separately.
