# Published clinic phone numbers

Depends on office-intake API PR50 and SDK PR35 (af5df9523c5bd337dad5761f767a04ab20480dc8).

Owners may deliberately publish one primary phone plus up to four additional numbers. Public profiles and new appointment snapshots carry these published contacts. Private account phones never populate the profile. Normalization removes duplicate primary/extra numbers. Explicit empty extras clear the list; older clients omitting the field preserve existing extras atomically in the directory UPSERT. Existing appointment snapshots remain unchanged after profile edits.

Validation: 459 API tests pass, including owner/tenant scope, public visibility, snapshot stability, duplicate normalization, legacy-write preservation and withdrawal. No new migration. No deployment or public AI activation performed.
