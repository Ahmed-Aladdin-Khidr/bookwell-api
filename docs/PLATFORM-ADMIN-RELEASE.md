# Minimum platform administration activation

Depends on supported push activation PR42. Enable only the existing platform feature gate; retain the encrypted PLATFORM_ADMIN_UIDS and PLATFORM_AUDIT_HMAC_KEY bindings. The personal Firebase UID and Cloudflare ownership were independently verified before configuring those bindings. No UID or key belongs in this repository.

Actual local Worker/D1 acceptance proved the allowlisted owner can review a synthetic clinic at 390px, record a required reason, pause/resume publication, and see the audit trail. A different signed-in account received 403. No production clinic was changed in that acceptance.

After deployment, require allowlisted personal-owner access and non-admin denial against production before launch. Do not treat this configuration receipt as production acceptance. Roll back by setting only PLATFORM_ADMIN_ENABLED to false; preserve all encrypted bindings, account data and audit records.
