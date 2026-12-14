# WordPress profile migration preparation

The legacy WordPress schema3 `firebase_uid` column stores SHA-256 of `projectId:uid`. The API accounts column stores the actual Firebase UID. Email is never an identity mapping, and the source hash must never be inserted as a raw UID.

`node tools/prepare-profile-import.mjs <private-snapshot.json> <private-uids.json> <new-private-output-directory>` validates a schema3 profile-only export from booking.aladdinpop.com / bookwell-77703, and a private JSON array of matching provider UIDs. Obtain those UIDs through an authorized provider source; do not invent or infer them from email. The source hash must match each supplied UID exactly, all profiles must be covered once, and unrelated/duplicate UIDs fail closed. No Firebase credentials are accepted. There are no network calls.

Input files must be regular, non-symlink files with no group/other permissions and at most2MiB. Output must be new and outside this source repository. Use an ignored personal private directory, never a public repository or download URL. The directory is0700; the private plan and numeric receipt are0600. Existing output is never overwritten. Errors and stdout do not reveal profile fields or UIDs.

The private plan preserves source IDs, profile fields and original creation timestamps as evidence, records the exact source SHA256, and prepares destination account rows with the verified UID mapping. The API account schema currently has no creation timestamp column; the source evidence must remain retained privately rather than silently discarded. Unsupported languages, unsafe numeric IDs, malformed fields, unknown provenance, clinical rows and count mismatches require review. No lossy truncation or email merge is performed.

This command does **not** import, freeze source writes, connect to D1, enable accounts or accept a launch. A preliminary export is valid preparation but never final migration evidence. Next gates: scoped source write freeze and in-flight request drain; fresh snapshot; live provider/account lifecycle acceptance; empty destination/revocation recheck; transactional import with source hash and rollback provenance; field/count reconciliation and verified rollback; deliberate account activation. Keep marketing/contact/analytics available during the scoped clinic cutover.


For this launch, the user explicitly approved preserving the unmatched legacy profile privately and starting a fresh SaaS identity. No identity mapping or transactional import is performed. The final frozen format2 archive and the production-account activation evidence are documented in PRODUCTION-ACCOUNT-RELEASE.md. The optional mapping tool above is not part of this approved fresh-profile release.
