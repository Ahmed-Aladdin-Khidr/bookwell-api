# Bookwell backend

Independent JavaScript backend with a standard Request/Response core, a Node.js development server and a Cloudflare Workers deployment entry point. Intended free storage: D1. Firebase Authentication remains the identity provider.

Run `npm test` and `npm start`. This initial foundation implements health and verifies authentication boundaries using injected test adapters. Production Firebase verification, D1 persistence and clinic feature endpoints are still pending; account routes fail closed until wired. Nothing in this repository has been deployed, and no WordPress records have been migrated.

Features are organized as accounts, clinics/staff, appointments, queue and consultations. The separately versioned bookwell-sdk OpenAPI contract is the client boundary. React and native Flutter consume reviewed, pinned generated clients. Do not log bearer tokens, patient data or form contents. Never replace live storage until migration, concurrency, access and rollback checks pass.
