import { resolveRoute } from "./routes.mjs";
// Browser origins are exact, reviewed URLs. Native clients send no Origin.
const permittedHeaders = new Set(["authorization", "content-type", "x-firebase-appcheck"]);
export function withCors(
  handle,
  allowedOrigins = [
    "https://booking.aladdinpop.com",
    "https://bookwell-web.pages.dev",
    "https://app.booking.aladdinpop.com",
    "https://app.bookwell.aladdinpop.com",
  ],
) {
  const allowed = new Set(allowedOrigins);
  return async (request) => {
    const origin = request.headers.get("origin");
    const base = {
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      vary: "Origin",
    };
    if (origin !== null && !allowed.has(origin))
      return new Response(null, { status: 403, headers: base });
    const route = resolveRoute(new URL(request.url).pathname);
    if (
      ["calendlyAuthorize", "calendlyComplete"].includes(route?.kind) &&
      origin !== null &&
      origin !== "https://app.booking.aladdinpop.com"
    )
      return new Response(null, { status: 403, headers: base });
    const credentialedIntegration =
      origin === "https://app.booking.aladdinpop.com" &&
      ["calendlyAuthorize", "calendlyComplete"].includes(route?.kind);
    const cors =
      origin === null
        ? {}
        : {
            "access-control-allow-origin": origin,
            "access-control-expose-headers": "X-Request-Id",
            ...(credentialedIntegration
              ? { "access-control-allow-credentials": "true" }
              : {}),
          };
    if (request.method === "OPTIONS") {
      const requested = request.headers.get("access-control-request-method");
      const headers = (
        request.headers.get("access-control-request-headers") || ""
      )
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      const valid =
        origin !== null &&
        resolveRoute(new URL(request.url).pathname)?.methods.includes(
          requested,
        ) &&
        headers.every((header) => permittedHeaders.has(header));
      return new Response(null, {
        status: valid ? 204 : 403,
        headers: {
          ...base,
          ...cors,
          ...(valid
            ? {
                "access-control-allow-methods": requested,
                "access-control-allow-headers":
              "Authorization, Content-Type, X-Firebase-AppCheck",
                "access-control-max-age": "600",
              }
            : {}),
        },
      });
    }
    const response = await handle(request);
    const headers = new Headers(response.headers);
    headers.append("vary", "Origin");
    for (const [name, value] of Object.entries(cors)) headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
