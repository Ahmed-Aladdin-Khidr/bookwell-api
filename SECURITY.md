# Security and release checks

This is public personal source. Server credentials, signing keys, service-account private keys and patient/account records must never be committed. Use encrypted hosting/repository secrets. Do not send secret values or patient data in an issue; use GitHub private vulnerability reporting where available.

The security workflow scans available Git history using Gitleaks8.30.1, with pinned official archive hashes and100% redaction. Its output is finding metadata only. Full CI checkout includes all history. The three exact historical ignore fingerprints correspond to the project's intentionally public Firebase client identifier in wrangler.json; no whole rule, file or future key is ignored. Live key/API restrictions remain a separate deployment review. Firebase guidance: https://firebase.google.com/docs/projects/api-keys .

CodeQL security-extended queries analyze JavaScript/TypeScript. The SARIF gate fails on high/critical security scores or error-level findings; missing reports/metadata fail closed. Medium findings remain visible for review. Action dependencies are pinned to reviewed commits, credentials are not persisted by checkout, and no pull_request_target workflow executes untrusted source with production secrets.

Before release, require secret-scan and code-security alongside existing tests, and verify production credentials/key restrictions, actual role/tenant boundaries and deployment checks. This workflow does not prove runtime authorization, privacy compliance or all-platform acceptance. Roll out the equivalent gates to all core repositories before the MVP release.
