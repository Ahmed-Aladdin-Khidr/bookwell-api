# Firebase lookup in the Worker runtime

The production current-account check intentionally uses `redirect: "error"` so tokens are not forwarded through provider redirects. Workerd requires the `fetch_redirect_error` compatibility flag for that option. Without it, fetch throws before sending the lookup; the application safely responds503.

Enable the compatibility flag rather than following redirects or removing the live account check. The actual local Worker reproduced503 at identity fetch before the change, then completed real verified Google identity lookup after it. GET/me returned404 for the empty local database; POST/session then returned200 using isolated local D1. No production records were written. All317 API tests passed including the configuration regression. A separate actual Workerd regression also proves failure without the flag and success with the configured flag using a synthetic provider response and zero external requests. This does not prove a production fix until the reviewed change is deployed and live acceptance is repeated.

Local runtime: wrangler dev --local --ip127.0.0.1 --port9457 with a dedicated persist-to directory. Never use --remote for this test. Synthetic local invitation keys must be configured separately before invitation acceptance; production secrets are not copied into local storage.
