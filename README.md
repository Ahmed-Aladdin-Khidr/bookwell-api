# Bookwell backend

Independent JavaScript backend with a standard Request/Response core, a Node.js development server and a Cloudflare Workers deployment entry point. Intended free storage: D1. Firebase Authentication remains the identity provider.

Run `npm test` and `npm start`. This initial foundation implements health and verifies authentication boundaries using injected test adapters. Production Firebase verification, D1 persistence and clinic feature endpoints are still pending; account routes fail closed until wired. Nothing in this repository has been deployed, and no WordPress records have been migrated.

Features are organized as accounts, clinics/staff, appointments, queue and consultations. The separately versioned bookwell-sdk OpenAPI contract is the client boundary. React and native Flutter consume reviewed, pinned generated clients. Do not log bearer tokens, patient data or form contents. Never replace live storage until migration, concurrency, access and rollback checks pass.

Product-event work in the feature branch adds strict categorical validation, bounded request sizes, DNT opt-out, hashed sessions, idempotent D1 writes and30-day cleanup. It consumes the generated validator pinned to SDK commit30713e9. The production adapter requires both a dedicated D1 binding and Cloudflare rate limiter, failing closed when either is unavailable. This is not deployed; platform emitters/consent, real D1 bindings and collection evidence on all platforms remain release requirements. Tutorials need highlight/Next/Back/Skip/replay with accessible focus, EN/AR and start/step/skip/completion events, independently implemented in React and Flutter.

Rate-limit deployment follows [Cloudflare’s documented binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/): unique namespace, 60-second window, initially60 event batches/IP/location. This is an approximate abuse guard, not a global billing cap. Never persist the IP with event rows. The dedicated D1 migration includes optional bounded tutorial action/step, idempotent event IDs and30-day retention.
