# Account service diagnostics

On private account routes, a503 response includes `x-bookwell-service-stage` with one of four fixed categories: `request_limit`, `identity`, `write_limit`, or `account`. Existing status/code/requestId and no-store behavior stay intact. Successful responses and ordinary rejected authentication have no stage header.

This reports only the failed processing boundary. It does not expose exception messages, identity fields, tokens, SQL, provider payloads, secret values or stack traces, and emits no logs. The identity stage covers provider-current-account availability, while account covers persistence/domain service availability. Inspect the existing requestId and reproduce only with scoped authorized QA identities; do not weaken verification or rate limits to bypass a failure.

Acceptance: regression tests cover every stage, absence on200/401, and sensitive exception text exclusion. Deployment is required before this header can diagnose a live503. It does not resolve the underlying failure by itself.
