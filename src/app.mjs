import { withCors } from "./cors.mjs";
// Standard Request/Response handler shared by Node and the Workers deployment.
import { validateEvents } from "./events.mjs";
import { ApiFailure } from "./errors.mjs";
import { readJson } from "./json-body.mjs";
const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};
function createHandler({
  verifyIdentity,
  accounts,
  eventStore,
  eventLimiter,
} = {}) {
  return async function handle(request) {
    const requestId = crypto.randomUUID();
    const reply = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...headers, "x-request-id": requestId },
      });
    const error = (code, status) => reply({ code, requestId }, status);
    const url = new URL(request.url);
    if (url.pathname === "/v1/health" && request.method === "GET")
      return reply({ status: "ok", contractVersion: "0.2.0" });
    if (url.pathname === "/v1/events") {
      if (request.method !== "POST") return error("method_not_allowed", 405);
      if (request.headers.get("dnt") === "1")
        return new Response(null, { status: 204, headers });
      if (!request.headers.get("content-type")?.startsWith("application/json"))
        return error("invalid_events", 415);
      const advertised = Number(request.headers.get("content-length") || 0);
      if (!Number.isFinite(advertised) || advertised > 20000)
        return error("payload_too_large", 413);
      if (!eventStore) return error("service_not_ready", 503);
      if (eventLimiter) {
        try {
          if (!(await eventLimiter(request))) return error("rate_limited", 429);
        } catch {
          return error("temporarily_unavailable", 503);
        }
      }
      let batch;
      try {
        const reader = request.body?.getReader();
        if (!reader) return error("invalid_events", 400);
        const chunks = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 20000) {
            await reader.cancel();
            return error("payload_too_large", 413);
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        batch = validateEvents(JSON.parse(new TextDecoder().decode(bytes)));
      } catch {
        return error("invalid_events", 400);
      }
      try {
        await eventStore.append(batch);
        return reply({ accepted: true }, 202);
      } catch {
        return error("temporarily_unavailable", 503);
      }
    }
    if (!["/v1/session", "/v1/me", "/v1/clinics"].includes(url.pathname))
      return error("not_found", 404);
    const expected = {
      "/v1/session": ["POST"],
      "/v1/me": ["GET", "PATCH"],
      "/v1/clinics": ["POST"],
    }[url.pathname];
    if (!expected.includes(request.method))
      return error("method_not_allowed", 405);
    const match = /^Bearer ([^\s]+)$/.exec(
      request.headers.get("authorization") || "",
    );
    if (!match) return error("sign_in_required", 401);
    if (!verifyIdentity || !accounts) return error("service_not_ready", 503);
    let identity;
    try {
      identity = await verifyIdentity(match[1]);
    } catch {
      return error("sign_in_required", 401);
    }
    if (!identity?.uid || identity.emailVerified !== true)
      return error("verification_required", 403);
    try {
      if (url.pathname === "/v1/session")
        return reply(await accounts.createSession(identity));
      if (url.pathname === "/v1/me" && request.method === "GET")
        return reply(await accounts.getAccount(identity));
      if (url.pathname === "/v1/me" && request.method === "PATCH")
        return reply(
          await accounts.updateProfile(identity, await readJson(request)),
        );
      return reply(
        await accounts.createClinic(identity, await readJson(request)),
        201,
      );
    } catch (failure) {
      return failure instanceof ApiFailure
        ? error(failure.code, failure.status)
        : error("temporarily_unavailable", 503);
    }
  };
}

export function createApp(options = {}) {
  return withCors(createHandler(options), options.allowedOrigins);
}
