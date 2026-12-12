# Authorized notification appointment context

SDK0.11.1 is pinned to merged4bad890. The patient-owned GET already exists; the new authenticated staff GET /clinics/{clinicId}/appointments/{appointmentId} reuses current clinic access rules. Clinic owners/reception see their clinic records; other practitioners only assigned records. Deleted patients are excluded. The final read rechecks current role/identity/assignment and recomputes clinical capability; workspace ownership alone never permits clinical transitions. Notification identifiers grant no authority.

Patient notification clinic labels come from the consented booking snapshot. Internal workspace names stay in staff projections. Existing care remains readable after public withdrawal/platform pause. Unknown query data is rejected and all responses are no-store; normal authentication, body/method/CORS/rate guards apply.

Verification:198 backend tests and deployment dry run pass, including role/assignment races after reading contacts, patient tombstones, cross-clinic scope, private-label separation, current owner capability after reassignment and HTTP guards. Both activation flags remain false. Deployment acceptance is read-only.

Client appointment context must use fresh generated-client reads, clear private details on UID/permission changes and collect only categorical open_notification/refresh outcomes. Opening details does not silently mark a notification read. React/native browser/emulator and deployed analytics gates remain separate.
