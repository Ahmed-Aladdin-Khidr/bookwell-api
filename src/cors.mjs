// Browser origins are exact, reviewed URLs. Native clients send no Origin.
const methods = new Map([
  ["/v1/health", ["GET"]],
  ["/v1/session", ["POST"]],
  ["/v1/me", ["GET", "PATCH"]],
  ["/v1/clinics", ["POST"]],
  ["/v1/events", ["POST"]],
]);
const permittedHeaders = new Set(["authorization", "content-type"]);
export function withCors(
  handle,
  allowedOrigins = ["https://booking.aladdinpop.com"],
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
    const cors =
      origin === null
        ? {}
        : {
            "access-control-allow-origin": origin,
            "access-control-expose-headers": "X-Request-Id",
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
        methods.get(new URL(request.url).pathname)?.includes(requested) &&
        headers.every((header) => permittedHeaders.has(header));
      return new Response(null, {
        status: valid ? 204 : 403,
        headers: {
          ...base,
          ...cors,
          ...(valid
            ? {
                "access-control-allow-methods": requested,
                "access-control-allow-headers": "Authorization, Content-Type",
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
