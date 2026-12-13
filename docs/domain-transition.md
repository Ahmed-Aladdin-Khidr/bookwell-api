# Separate Bookwell API address

Bookwell marketing is moving to `bookwell.aladdinpop.com`, while the original fictional studio remains on `booking.aladdinpop.com`. This focused backend change prepares `api.bookwell.aladdinpop.com` as an additional custom domain on the same personal Worker/D1 deployment. It retains `api.booking.aladdinpop.com` during client transition; there is no HTTP redirect or database migration.

The new browser app origin is exactly `https://app.bookwell.aladdinpop.com`. Public marketing at `https://bookwell.aladdinpop.com` does not gain private API CORS access. Insecure, suffix-spoofed, alternate-port and nested origins remain rejected. Private replies remain noindex/no-store, and no cookie credentials are enabled for the new origin.

Account, push, platform-admin and Calendly activation flags remain false. Deferred Calendly browser binding and redirects remain unchanged and disabled; migration of that later feature is outside this PR. Existing notification destinations are retained until the separately verified client cutover. No analytics consent or retention policy changes.

Before merge, the personal-owner-verified Cloudflare preflight found no DNS records at the three proposed Bookwell hostnames. After deployment, verify the new API's real TLS/health/CORS responses and its exact custom-domain ownership. Worker custom-domain deployment must not replace unrelated DNS. Do not claim the new address is live from a dry-run or green CI alone. Update web/native clients and public links only through their own focused PRs after the destination is verified. Keep the existing endpoint available until client acceptance passes.
